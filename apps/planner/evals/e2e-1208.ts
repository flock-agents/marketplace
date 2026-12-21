// End to end on 8 Dec's fixes, in process (no stack, no server): the same boot and ops the live-families cases use, but a whole
// conversation on one home, printing what the family was told each turn. Neutral names, fake data, temp dirs. Costs real money.
//   bun evals/e2e-1208.ts [--out evals/results/e2e-1208]
// Home A: a setup restart. Home B: a husband's voice-note line, the two Saturday messages (an option, then its pairing), a week plan.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../server/testkit";
import { appModel, arg, spend } from "./lib/model";
import { answerText, tellTurn } from "./lib/answer";
import { loadFamily, seedFamily, type FamilyFixture } from "./live-families";

type Kit = Awaited<ReturnType<typeof boot>>;
const NOW = new Date("2026-12-08T12:00:00+05:30");
import { PROD_UPSTREAM as UPSTREAM } from "./lib/prod";
import { EVAL_MAX_ROUNDS } from "../server/core/loop";
// The evals run four revise rounds (owner, 20 Dec); the app runs MAX_REVISE_ROUNDS.
process.env.PLANNER_MAX_ROUNDS ??= String(EVAL_MAX_ROUNDS);
/** The fixture's real names out, neutral ones in. */
const NAMES: [RegExp, string][] = [[/Lata/g, "Meera"], [/Yash/g, "Aarav"], [/Manish/g, "Arun"], [/Appa/g, "Dad"]];
const neutral = (f: FamilyFixture): FamilyFixture => {
  let t = JSON.stringify(f);
  for (const [re, to] of NAMES) t = t.replace(re, to);
  return JSON.parse(t);
};
/** The family before the reel: the one father node kept (named Gopal), no Satti Soru need, the reel in the chat. */
const family = (): FamilyFixture => {
  const f = neutral(loadFamily("family-b"));
  const dad = f.tree.find((n) => n.id === "father"), keep = f.tree.find((n) => n.id === "father-in-law");
  const tree = f.tree.filter((n) => n.id !== "father").map((n: any) => {
    const needs = n === keep ? [...n.needs, ...(dad?.needs ?? [])] : n.needs;
    // Dad has a name of his own: the fixture's "my father-in-law" is a placeholder that read as "for my father-in-law" in plans.
    return { ...n, ...(n === keep ? { name: "Gopal" } : {}), needs: needs.filter((x: any) => !/satti soru/i.test(x.text)) };
  });
  return { ...f, tree, routine: { ...f.routine, where: f.routine.where.filter((w: any) => w.who !== "father") },
    setup: { ...f.setup, chat: [...(f.setup.chat ?? []), { who: "Arun", relation: "husband", text: "https://www.instagram.com/reel/DRk8sattiSoru/" },
      { who: "Assistant", text: "That reel is Egg Satti Soru, a clay-pot egg rice. Want me to do anything with it?" }] } };
};

const out = arg("out") ?? join(import.meta.dir, "results", "e2e-1208");
mkdirSync(out, { recursive: true });
const lines: string[] = [];
const say = (s: string) => { lines.push(s); console.log(s); };
const msg = (r: any) => answerText(r);

async function home(fn: (k: Kit) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "flock-test-e2e-1208-"));
  try {
    const k = await boot({ dataDir: dir, dbFile: join(dir, "app.db"), model: appModel({ upstream: UPSTREAM, prodTiers: true }), now: () => NOW });
    seedFamily(k, family());
    await fn(k);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
/** `meals`: the dated meals the line names, as the Butler passes them to update_plan (fix round 31); none by default. */
async function tell(k: Kit, who: string, relation: string, text: string, title: string, meals: { date: string; meal: string }[] = []) {
  const r: any = await tellTurn(k, { lines: [{ text, who, relation }] }, meals);
  say(`\n### ${title}\n${who} (${relation}): ${text}\n--- sent ---\n${msg(r)}\n${r?.question ? `\n--- question ---\n${r.question}${r.options ? ` [${r.options.join(" | ")}]` : ""}` : ""}\n--- end (done=${r?.done}) ---${r?.focus ? `\nfocus for the assistant: ${String(r.focus).slice(0, 500)}` : ""}`);
  return r;
}

say("# e2e 1208 (in process, fake household, neutral names)");
await home(async (k) => {
  await tell(k, "Meera", "self", "lets start the meal planning from start", "1. Setup restart");
  say(`setup.review set: ${!!k.planner.week.households.load().setup.review}`);
});
await home(async (k) => {
  await tell(k, "Arun", "husband", "uh hi, it's Arun, so uh, Aarav doesn't like the bottle gourd, and can we do paneer on Friday dinner, ok thanks", "2. A husband's voice-note line", [{ date: "2026-12-11", meal: "Dinner" }]);
  await tell(k, "Arun", "husband", "Add this rice for Saturday lunch option", "3. Saturday option", [{ date: "2026-12-12", meal: "Lunch" }]);
  await tell(k, "Arun", "husband", "since the satti soru already has egg in it, no egg curry or boiled eggs, and steamed rice for dad", "4. Saturday pairing", [{ date: "2026-12-12", meal: "Lunch" }]);
  await tell(k, "Arun", "husband", "what have you saved for Saturdays?", "4b. Saved rules listed");
  const p: any = await k.op("plan", { week_start: "2026-12-14" });
  say(`\n### 5. A week plan (14 Dec)\n--- sent ---\n${msg(p)}\n--- end ---`);
  const meals = k.planner.week.plans.list("2026-12-14", "2026-12-20");
  say(`planned meals: ${meals.length}`);
  for (const m of meals) say(`  ${m.date} ${m.meal}: ${m.dishes.join(" + ")}`);
});
say(`\nspend: $${spend.cost.toFixed(4)} over ${spend.calls} calls`);
writeFileSync(join(out, "transcript.md"), lines.join("\n") + "\n");
