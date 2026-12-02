// The planner's code rules' measured changes (server/ruleImpact.ts), read only: per rule, how often it changed something,
// and a few examples. `bun scripts/rule-impact.ts <path to rule-impact.jsonl> [examples per rule]`.
import { readFileSync } from "node:fs";
import type { RuleImpact } from "../server/ruleImpact";

const [file, n = "3"] = process.argv.slice(2);
if (!file) { console.error("usage: bun scripts/rule-impact.ts <rule-impact.jsonl> [examples per rule]"); process.exit(1); }
const show = (v: unknown) => (v === null || v === undefined ? "-" : typeof v === "string" ? v : JSON.stringify(v));
const events = readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as RuleImpact]; } catch { return []; } });
const byRule = new Map<string, RuleImpact[]>();
for (const e of events) byRule.set(e.rule, [...(byRule.get(e.rule) ?? []), e]);
console.log(`${events.length} changes by ${byRule.size} rules`);
for (const [rule, es] of [...byRule].sort((a, b) => b[1].length - a[1].length)) {
  const effects = [...new Set(es.map((e) => e.effect))].join(", ");
  console.log(`\n${rule}: ${es.length} (${effects}; ${es[0].stage})`);
  for (const e of es.slice(0, Number(n))) console.log(`  "${show(e.quote)}"\n    ${show(e.before)} -> ${show(e.after)}`);
}
