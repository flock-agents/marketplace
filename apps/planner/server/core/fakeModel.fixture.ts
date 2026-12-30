// A fake model for the core's tests: each purpose answers from a list in order (the last answer repeats), and every call is
// recorded (purpose, system, user), so a test holds the pipeline's trace and what each prompt carried.
// An ingredient's values (ingredients.ts) are answered from a fixture food's name (fixtureFood) unless a test gives answers.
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
    // An ingredient's values (ingredients.ts): answered from the fixture foods' own names unless a test gives answers, and kept out
    // of `calls` like contents, so a test about the plan's steps sees only those.
    if (req.purpose === "ingredients" && !answers.ingredients) { unlisted.push(req); return { ok: true, json: ingredientsAnswer(req), model: "fake" }; }
    if (req.purpose === "ingredient_web" && !answers.ingredient_web) { unlisted.push(req); return { ok: true, json: { foods: [] }, model: "fake" }; }
    calls.push(req);
    const list = answers[req.purpose ?? ""];
    if (!list?.length) return { ok: false, code: "unavailable", message: `no fake answer for ${req.purpose}` };
    const n = used[req.purpose!] ?? 0;
    used[req.purpose!] = n + 1;
    const a = list[Math.min(n, list.length - 1)];
    const json = typeof a === "function" ? (a as (r: ModelRequest) => unknown)(req) : a;
    return { ok: true, json, model: "fake" };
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

/** An answer's facts as one text (round 4: the planner answers facts, the Butler writes the reply), for the tests that check
 *  what the family is told: the view, then what was saved, the notes, what is still short and the asks, each on its own. */
export function said(a: any): string {
  if (!a) return "";
  const f = a.facts ?? {};
  // still_short is one plain fact a person and target (facts.ts shortFacts, round 14); an older per-day entry reads as before.
  const short = (f.still_short ?? a.still_short ?? []).map((s: { person: string; what: string; day?: string; have: string; aim: string; fact?: string }) =>
    s.fact ?? `${s.person === "you" ? "You are" : `${s.person} is`} short of ${s.what} on ${s.day}: ${s.have}, aim ${s.aim}.`);
  // 5.7.0-beta.7 (stage's answers, owner 20 Dec): the plan's text is the message (before the first plan), what was kept is `kept`,
  // the planner's own questions are `confirm` (after it) or in the message, the rest is `facts`.
  // After the first plan the only message is the planner's own question (SEND_ASK), asked after the answer, as its ask was.
  const own = typeof a.instructions === "string" && a.instructions.startsWith("Send message to the family exactly as written");
  // The meals it changed or lists, one line each ("Tuesday Dinner: Phulka, Dal"), as the Butler reads them.
  const meals = [...(f.changed ?? []), ...(f.meals ?? [])].map((m: { day: string; meal: string; dishes: string }) => `${m.day} ${m.meal}: ${m.dishes}`);
  return [own ? null : a.message, ...meals, ...(a.saved ?? []), ...(a.kept?.facts ?? []), ...(f.rules ?? []), ...(f.notes ?? []), ...short, ...(a.confirm ?? []), f.failed, f.sources ?? a.sources,
    own ? a.message : null].filter(Boolean).join("\n\n");
}

/** tell with the family's lines, as the setup sends them: its read re-plans the meals it touches in the same call (owner, 21 Dec:
 *  nothing is owed to update_plan). Kept for the tests written when a change after the first plan went on to update_plan. */
export async function tellAndUpdate(k: { op: (name: string, payload?: object) => Promise<any> }, payload: object, _write?: unknown): Promise<any> {
  return k.op("tell", payload);
}

/** What a numbers call asked (numbers.ts readBatch): the dishes, and the tracked people with the dishes to give a portion of. */
export const numbersAsked = (req: ModelRequest) => {
  const lines = req.user.split("\n"), at = lines.indexOf("People (JSON):");
  return { dishes: JSON.parse(lines[1]) as string[], people: (at >= 0 ? JSON.parse(lines[at + 1]) : []) as { id: string; stage: string | null; dishes: { dish: string; unit?: string }[] }[] };
};

const NUTRIENT_KEYS = ["kcal", "protein_g", "carbs_g", "fat_g", "fibre_g"] as const;
/** A fixture ingredient whose name carries its values per 100 g ("test food kcal=150 protein_g=7 ..."): the fake answers its
 *  ingredients call from the name, so 100 g of it gives a dish exactly these numbers. */
export const fixtureFood = (per: Partial<Record<(typeof NUTRIENT_KEYS)[number], number>>): string => `test food ${NUTRIENT_KEYS.map((k) => `${k}=${per[k] ?? 0}`).join(" ")}`;
const fixtureValues = (name: string): Record<string, number> | null => {
  if (!name.startsWith("test food ")) return null;
  return Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, Number(new RegExp(`${k}=([\\d.]+)`).exec(name)?.[1] ?? 0)]));
};
/** An ingredients answer (ingredients.ts pick): a fixture food is none of the candidates, with its own values as the estimate;
 *  any other ingredient is its first candidate, or none with no estimate. */
export const ingredientsAnswer = (req: { user: string }) => {
  const asked = JSON.parse(req.user.slice(req.user.indexOf("\n") + 1)) as { name: string; candidates: { id: string }[] }[];
  return { ingredients: asked.map((x) => { const v = fixtureValues(x.name); return v ? { name: x.name, pick: "none", ...v } : { name: x.name, pick: x.candidates[0]?.id ?? "none" }; }) };
};
/** A dish row as the numbers call answers it: a row with numbers (`{ unit, kcal, ... }`) is 100 g of a fixture food with them. */
export const asIngredients = (row: Record<string, unknown>): object => ("ingredients" in row || !("kcal" in row) ? row
  : { unit: row.unit, ingredients: [{ name: fixtureFood(row as Record<string, number>), grams: 100 }] });

/** A numbers answer: each dish asked with `row(dish)` (its unit and numbers, or its ingredients), and for each person asked about it
 *  `count(dish, who)` (1 by default) as their portion (round 6 fix I1: the portions come with the numbers), sized for `stage(who)`
 *  (adult by default). Numbers become 100 g of a fixture food with them (asIngredients). */
export const numbersAnswer = (row: (dish: string) => object, count: (dish: string, who: string) => number = () => 1, stage: (who: string) => string = () => "adult") => (req: ModelRequest) => {
  const a = numbersAsked(req);
  return { dishes: a.dishes.map((dish) => ({ dish, ...asIngredients(row(dish) as Record<string, unknown>),
    portions: a.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: count(dish, p.id), stage: stage(p.id) })) })) };
};

/** What an answer tells, as one text for a test to read (stage's 5.6.2 tests, merged): its `message` when it has one, then its
 *  facts as `said` reads them (the view, what was saved, the notes, what is still short and the asks). */
export function told(r: any): string {
  return said(r);
}

/** The setup of a family with only these meals: the main ones not among them were left out, the other questions answered. */
export function leftOut(questions: readonly string[], meals: readonly { name: string }[]): { answered: string[]; skipped: string[] } {
  const skipped = ["Breakfast", "Lunch", "Dinner"].filter((m) => !meals.some((x) => x.name === m)).map((m) => `family${m}`);
  return { answered: questions.filter((q) => !skipped.includes(q)), skipped };
}
