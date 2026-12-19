// A fake model for the core's tests: each purpose answers from a list in order (the last answer repeats), and every call is
// recorded (purpose, system, user), so a test holds the pipeline's trace and what each prompt carried.
// What a new dish contains (contents.ts) is read only for a test that gives it
// answers: otherwise that call reads nothing (as a failed call: nothing is kept, only dish names are checked) and is kept in
// `unlisted`, out of `calls` and `purposes()`, so a test about the plan's own steps sees only those.
import type { ModelCall, ModelRequest } from "../model";
import { readFileSync } from "fs";
import { join } from "path";

export type Answer = unknown | ((req: ModelRequest) => unknown);
export type Fake = ModelCall & { calls: ModelRequest[]; purposes: () => string[]; unlisted: ModelRequest[] };

export function fakeModel(answers: Partial<Record<string, Answer[]>>): Fake {
  const calls: ModelRequest[] = [];
  const unlisted: ModelRequest[] = [];
  const used: Record<string, number> = {};
  const call = (async (req: ModelRequest) => {
    if (req.purpose === "contents" && !answers.contents) { unlisted.push(req); return { ok: false, code: "unavailable", message: "no fake answer for contents" }; }
    calls.push(req);
    const list = answers[req.purpose ?? ""];
    if (!list?.length) return { ok: false, code: "unavailable", message: `no fake answer for ${req.purpose}` };
    const n = used[req.purpose!] ?? 0;
    used[req.purpose!] = n + 1;
    const a = list[Math.min(n, list.length - 1)];
    return { ok: true, json: typeof a === "function" ? (a as (r: ModelRequest) => unknown)(req) : a, model: "fake" };
  }) as Fake;
  call.calls = calls;
  call.unlisted = unlisted;
  call.purposes = () => calls.map((c) => c.purpose ?? "");
  return call;
}

/** A real conversation from an eval run (fixtures/*.json): the family's and the Butler's lines in order. */
export type Line = { who: string; text: string };
export const conversation = (name: string): Line[] => JSON.parse(readFileSync(join(import.meta.dir, "fixtures", `${name}.json`), "utf8"));

/** The family's lines of a conversation, numbered from 0. */
export const familyLines = (c: Line[]): Line[] => c.filter((l) => l.who !== "Butler");

/** A score answer where everything passes, for the meals given. */
export const allPass = (meals: { date: string; meal: string; plates: { who: string }[] }[], needIds: string[] = []) => ({
  meals: meals.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => ({ who: p.who, score: 9, ok: true, why: "fine" })) })),
  sessions: [], variety: { score: 8, ok: true, why: "varied", meals: [] },
  needs: needIds.map((id) => ({ id, met: true, why: "kept", meals: [] })),
});

/** tell, then update_plan with tell's plan_update meals when it answered one, as the Butler does in one turn (owner, 10 Dec): one answer,
 *  tell's with update_plan's message joined before its own (the order the old tell's one reply had, which these tests check;
 *  the family sees tell's first) and update_plan's `changed`. For the tests written before tell stopped
 *  re-planning for a saved change. update_plan's `kept` (owner 18 Dec) is the joined answer's. */
export async function tellAndUpdate(k: { op: (name: string, payload?: object) => Promise<any> }, payload: object): Promise<any> {
  const told = await k.op("tell", payload);
  if (!told?.plan_update) return told;
  const done = await k.op("update_plan", { meals: told.plan_update.meals });
  if (!done?.ok) return { ...told, update: done };
  // What was kept travels with update_plan's answer when one was owed (owner 18 Dec): the joined answer carries it.
  // After the first plan (owner 19 Dec) both answer facts, never a message: the joined answer carries both, update_plan's first.
  const facts = done.facts || told.facts ? joinFacts(done.facts, told.facts) : undefined;
  return { ...told, message: [done.message, told.message].filter(Boolean).join("\n\n"), changed: done.changed, update: done,
    ...(done.kept ? { kept: done.kept, kept_say: done.kept_say } : {}), ...(facts ? { facts, facts_say: done.facts_say ?? told.facts_say } : {}) };
}

/** Two answers' facts as one: lists joined (the first's first), a single value the first's when it has one. */
export function joinFacts(a: Record<string, unknown> = {}, b: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { ...b };
  for (const [k, v] of Object.entries(a)) out[k] = Array.isArray(v) && Array.isArray(b[k]) ? [...v, ...(b[k] as unknown[])] : v ?? b[k];
  return out;
}

/** What an answer tells, as one text for a test to read: its `message` (the first plan, and anything before it), or after the
 *  first plan (owner 19 Dec) its facts, one per line: the changed meals, the meals asked about ("Saturday Lunch: Rice, Dal"),
 *  the saved rules, the notes and the failure's reason. */
export function told(r: any): string {
  const meal = (m: { day: string; meal: string; dishes: string }) => `${m.day} ${m.meal}: ${m.dishes}`;
  const f = r?.facts ?? {};
  return [r?.message, ...(f.changed ?? []).map(meal), ...(f.meals ?? []).map(meal), ...(f.rules ?? []), ...(f.notes ?? []), f.failed]
    .filter((x) => typeof x === "string" && x).join("\n");
}
