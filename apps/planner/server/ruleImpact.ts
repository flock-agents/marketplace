// What the planner's own code rules change (owner, 30 Nov: measure them before deciding to keep them). Logging only: a rule
// records one event each time it changes what a model read or what the plan would otherwise be; a rule that changed nothing
// records nothing. Events go to the app's own data dir as JSON lines (never sent anywhere), one log line each, and the last
// few stay in memory for tests. No behaviour depends on them.
import { appendFileSync, existsSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

export type RuleEffect = "dropped" | "changed" | "split" | "merged" | "rescoped" | "added" | "renamed";
export type RuleImpact = { at: string; stage: string; rule: string; quote: string; before: unknown; after: unknown; effect: RuleEffect };

/** The events kept in memory (tests read them), the most recent last. */
const KEPT = 500;
const recent: RuleImpact[] = [];
let file: string | null = null;
let log: (line: string) => void = (line) => console.log(line);

/** Where the events go: the app's data dir (rule-impact.jsonl in it), and the log; null: memory only. */
export function configureRuleImpact(o: { dataDir?: string | null; log?: (line: string) => void }): void {
  file = o.dataDir ? join(o.dataDir, "rule-impact.jsonl") : null;
  if (o.log) log = o.log;
}

const short = (v: unknown): string => { const t = typeof v === "string" ? v : JSON.stringify(v); return (t ?? "").length > 120 ? `${t.slice(0, 117)}...` : t ?? ""; };

/** One change a code rule made. Never throws: a failed write is only logged. */
export function ruleImpact(e: Omit<RuleImpact, "at">): void {
  if (JSON.stringify(e.before) === JSON.stringify(e.after) && e.effect !== "dropped" && e.effect !== "added") return;
  const event: RuleImpact = { at: new Date().toISOString(), ...e };
  recent.push(event);
  if (recent.length > KEPT) recent.shift();
  log(`[planner] rule-impact: ${e.rule} ${e.effect}: "${short(e.quote)}" ${short(e.before)} -> ${short(e.after)}`);
  if (!file) return;
  appendRotated(file, `${JSON.stringify(event)}\n`, "rule-impact");
}

/** The events recorded since the last clear, oldest first (tests). */
export const ruleImpacts = (rule?: string): RuleImpact[] => recent.filter((e) => !rule || e.rule === rule);
export const clearRuleImpacts = (): void => { recent.length = 0; };

/** One line of a run's own record in the app's data dir (`<name>.jsonl`, never sent anywhere): what a model read answered, for
 *  a run's diagnosis. Never throws. */
export function dataLog(name: string, event: Record<string, unknown>): void {
  if (!file) return;
  appendRotated(join(file, "..", `${name}.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, name);
}

/** A data log's largest size: past it, the file becomes `<name>.1.jsonl` (the one before is dropped) and a new one starts. */
export const LOG_MAX_BYTES = 1_000_000;
/** One line added to a data log, rotated at LOG_MAX_BYTES keeping one previous file. Never throws. */
export function appendRotated(path: string, line: string, name: string, max = LOG_MAX_BYTES): void {
  try {
    if (existsSync(path) && statSync(path).size + line.length > max) renameSync(path, path.replace(/\.jsonl$/, ".1.jsonl"));
    appendFileSync(path, line);
  } catch (err) { log(`[planner] ${name}: not written (${(err as Error).message})`); }
}
