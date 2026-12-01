// Round 13 (owner, hard rule): nothing in the planner's code, comments or prompts names the simulated test families or their
// facts; they live only in test files and fixtures.
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readSystem, TIDY } from "./readPrompt";
import { PLAN_STYLE_READ } from "./score/setupStyle";
import { PLAN_EDIT_SYSTEM } from "./judge/planEdit";
import { MEAL_CHOICE_SYSTEM } from "./judge/mealChoice";
import { FINDINGS_NOTE, FINDINGS_NOTE_NO_ASK } from "./judge/findings";
import { SECTION_SYSTEMS } from "./score/sections";
import { REQUIREMENTS_SYSTEM } from "./requirements";
import { DIAGNOSE_SYSTEM } from "./planLoop";
import { CHECK_PURPOSES, checkRequest, type CheckKind } from "./factChecks";
import { HABITS_SYSTEM } from "./habits";
import { ACTION_PLAN_SYSTEM, DONE_CHECK_SYSTEM } from "./judge/feedbackPlan";

const NAMES = [/shiva/i, /ankita/i, /agastya/i, /gowri/i, /lakshmi/i, /yogesh/i, /kritika/i, /\b[ei]vaa?ni\b/i, /\bagasti\b/i, /\bappa\b/i, /\bkabir\b/i, /rajesh/i, /sunita/i, /\bmeera\b/i];
/** Their facts used as examples in a prompt (owner, round 13): each is a test family's own line. */
const FACTS = [/bisi bele bath on saturday/i, /saturday is bisi bele bath/i, /ragi dosa or oats/i, /ghee on (?:her )?chapati/i, /two phulkas/i, /parents[^.]{0,30}eggs/i, /7:30/];
const code = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? code(p) : /\.(ts|tsx|md)$/.test(f) && !/\.test\.ts$|fixture/i.test(f) ? [p] : []; });

describe("no test family in the planner", () => {
  it("no server file (code or comment) names one of them", () => {
    const hits = [...code(import.meta.dir), ...code(join(import.meta.dir, "../src"))].flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((l, i) => (NAMES.some((re) => re.test(l)) ? [`${p.slice(import.meta.dir.length + 1)}:${i + 1}`] : [])));
    expect(hits).toEqual([]);
  });
  it("no prompt uses their facts as examples", () => {
    for (const t of [readSystem(), PLAN_STYLE_READ, PLAN_EDIT_SYSTEM, MEAL_CHOICE_SYSTEM, FINDINGS_NOTE, FINDINGS_NOTE_NO_ASK, HABITS_SYSTEM, TIDY, ACTION_PLAN_SYSTEM, DONE_CHECK_SYSTEM, ...Object.values(SECTION_SYSTEMS), REQUIREMENTS_SYSTEM, DIAGNOSE_SYSTEM,
      ...(Object.keys(CHECK_PURPOSES) as CheckKind[]).map((k) => checkRequest(k, [], { lines: [], task: "update" }).system)]) for (const re of [...NAMES, ...FACTS]) expect(re.test(t), String(re)).toBe(false);
  });
});
