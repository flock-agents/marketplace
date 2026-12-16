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

/** An answer's facts as one text (round 4: the planner answers facts, the Butler writes the reply), for the tests that check
 *  what the family is told: the view, then what was saved, the notes, what is still short and the asks, each on its own. */
export function said(a: any): string {
  if (!a) return "";
  const short = (a.still_short ?? []).map((s: { person: string; what: string; day: string; have: string; aim: string }) =>
    `${s.person === "you" ? "You are" : `${s.person} is`} short of ${s.what} on ${s.day}: ${s.have}, aim ${s.aim}.`);
  return [a.view, ...(a.saved ?? []), ...(a.notes ?? []), ...short, ...(a.ask ?? []).map((x: { text: string }) => x.text), a.sources]
    .filter(Boolean).join("\n\n");
}

/** tell, then update_plan with tell's plan_update meals when it answered one, as the Butler does in one turn (owner, 10 Dec): one
 *  answer, both answers' facts together (update_plan's first) and update_plan's view when it has one. For the tests written
 *  before tell stopped re-planning for a saved change. */
export async function tellAndUpdate(k: { op: (name: string, payload?: object) => Promise<any> }, payload: object): Promise<any> {
  const told = await k.op("tell", payload);
  if (!told?.plan_update) return told;
  const done = await k.op("update_plan", { meals: told.plan_update.meals });
  if (!done?.ok) return { ...told, update: done };
  const both = (f: string) => [...(done[f] ?? []), ...(told[f] ?? [])];
  return { ...told, view: done.view ?? told.view, saved: both("saved"), notes: both("notes"), still_short: both("still_short"), ask: both("ask"),
    changed: done.changed, update: done };
}

/** What a numbers call asked (numbers.ts readBatch): the dishes, and the tracked people with the dishes to give a portion of. */
export const numbersAsked = (req: ModelRequest) => {
  const lines = req.user.split("\n"), at = lines.indexOf("People (JSON):");
  return { dishes: JSON.parse(lines[1]) as string[], people: (at >= 0 ? JSON.parse(lines[at + 1]) : []) as { id: string; stage: string | null; dishes: { dish: string; unit?: string }[] }[] };
};

/** A numbers answer: each dish asked with `row(dish)` (its unit and numbers), and for each person asked about it `count(dish, who)`
 *  (1 by default) as their portion (round 6 fix I1: the portions come with the numbers), sized for `stage(who)` (adult by default). */
export const numbersAnswer = (row: (dish: string) => object, count: (dish: string, who: string) => number = () => 1, stage: (who: string) => string = () => "adult") => (req: ModelRequest) => {
  const a = numbersAsked(req);
  return { dishes: a.dishes.map((dish) => ({ dish, ...row(dish),
    portions: a.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: count(dish, p.id), stage: stage(p.id) })) })) };
};
