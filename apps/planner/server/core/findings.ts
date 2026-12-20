// Findings: neutral facts code can see in a plan (a hard rule a dish breaks, a dish taken off still there, a target's day totals,
// new dishes past the week's allowance), handed to the planner as automatic observations: never rules, never verdicts; the model
// judges whether they matter. Variety is no finding: the scorer judges it from the plan's days and the family's recent days
// (removal round, 5.7.0-beta.14: code's repeat counting, its staple test and everything built on it are gone).

/** How the prompts introduce findings. */
export const FINDINGS_NOTE = "Findings (automatic observations from code, not rules; they may be wrong or may not matter):";

/** Findings as a prompt section; nothing when there are none. */
export const findingsSection = (findings: readonly string[]): string[] => (findings.length ? [FINDINGS_NOTE, ...findings.map((f) => `- ${f}`), ""] : []);
