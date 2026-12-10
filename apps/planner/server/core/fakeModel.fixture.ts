// A fake model for the core's tests: each purpose answers from a list in order (the last answer repeats), and every call is
// recorded (purpose, system, user), so a test holds the pipeline's trace and what each prompt carried. The read's check (verify)
// corrects nothing unless a test gives it answers. What a new dish contains (contents.ts) is read only for a test that gives it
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
    const list = answers[req.purpose ?? ""] ?? (req.purpose === "verify" ? [{}] : undefined);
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
 *  re-planning for a saved change. */
export async function tellAndUpdate(k: { op: (name: string, payload?: object) => Promise<any> }, payload: object): Promise<any> {
  const told = await k.op("tell", payload);
  if (!told?.plan_update) return told;
  const done = await k.op("update_plan", { meals: told.plan_update.meals });
  if (!done?.ok) return { ...told, update: done };
  return { ...told, message: [done.message, told.message].filter(Boolean).join("\n\n"), changed: done.changed, update: done };
}
