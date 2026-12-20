// A fake model for the core's tests: each purpose answers from a list in order (the last answer repeats), and every call is
// recorded (purpose, system, user), so a test holds the pipeline's trace and what each prompt carried.
// An ingredient's values (ingredients.ts) are answered from a fixture food's name (fixtureFood) unless a test gives answers.
// What a new dish contains (contents.ts) is read only for a test that gives it
// answers: otherwise that call reads nothing (as a failed call: nothing is kept, only dish names are checked) and is kept in
// `unlisted`, out of `calls` and `purposes()`, so a test about the plan's own steps sees only those.
import type { ModelCall, ModelRequest } from "../model";
import { readFileSync } from "fs";
import { join } from "path";
import { SCORER_SYSTEM } from "./decide";

export type Answer = unknown | ((req: ModelRequest) => unknown);
export type Fake = ModelCall & { calls: ModelRequest[]; purposes: () => string[]; unlisted: ModelRequest[] };

/** The last read answer's change words and touches: what the stand-in Butler of tellAndUpdate writes for update_plan (owner, 21 Dec:
 *  plan_update carries no words of the change; the Butler writes who, which meals and what it replaces from the chat). */
let lastRead: { change?: string | null; replan?: boolean; touches?: { date: string; meal: string; want?: string; remove?: string[]; keep?: string }[] } = {};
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
    if (req.purpose === "read") lastRead = (json ?? {}) as typeof lastRead;
    return { ok: true, json: req.purpose === "score" ? asPlanScorer(req, json) : json, model: "fake" };
  }) as Fake;
  call.calls = calls;
  call.unlisted = unlisted;
  call.purposes = () => calls.map((c) => c.purpose ?? "");
  return call;
}

/** The plan scorer's items in its prompt (decide.ts scorerPrompt): each id asked, with a meal item's meal key and every item's
 *  text (its lines up to the next item). */
export function scorerItems(req: { user: string }): { id: string; key: string | null; text: string }[] {
  const ids = (/(?:Answer each of these ids exactly once|gave no verdict for these ids): ([^.\n]+)/.exec(req.user)?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const body = req.user.slice(req.user.indexOf("Items to answer:"));
  return ids.map((id) => {
    const at = body.search(new RegExp(`^${id}: `, "m"));
    const rest = at < 0 ? "" : body.slice(at);
    const end = rest.search(/\n(?:M\d+|ASK|VARIETY|T\d+): /);
    const text = end < 0 ? rest : rest.slice(0, end);
    const key = /^M\d+: .*\((\d{4}-\d{2}-\d{2} [^)]+)\)$/m.exec(text)?.[1] ?? null;
    return { id, key, text };
  });
}

/** A score answer as the plan scorer reads it (testkit boots it, as in production; review 2 M8): an answer given in the 5.6 scorer's
 *  shape (meals with plates, variety, needs) is read into the plan scorer's items: a meal item fails when a plate of that meal fails
 *  (their reasons together), the variety item as the variety answer, the ask item when a need is not met (its meals the needs'),
 *  a target item passes. An answer with `items` is the plan scorer's own and goes as it is; any other prompt's too. */
function asPlanScorer(req: ModelRequest, json: unknown): unknown {
  if (req.system !== SCORER_SYSTEM || !json || typeof json !== "object" || "items" in json) return json;
  const j = json as { meals?: { date?: string; meal?: string; plates?: { who?: string; score?: number; ok?: boolean; why?: string }[] }[];
    variety?: { ok?: boolean; why?: string; meals?: string[] }; needs?: { id?: string; met?: boolean; why?: string; meals?: string[] }[] };
  return { items: scorerItems(req).map(({ id, key }) => {
    if (key) {
      const m = (j.meals ?? []).find((x) => `${x.date} ${x.meal}` === key);
      const plates = m?.plates ?? [], bad = plates.filter((p) => p.ok === false);
      const quality = plates.length ? (plates.reduce((a, p) => a + (typeof p.score === "number" ? p.score : 0), 0) / plates.length) * 0.4 : 3;
      // A failing meal sits below the bar (decide.ts QUALITY_BAR; fix round 6, ruling 6), as the rubric asks.
      return bad.length ? { id, fail: true, why: bad.map((p) => `${p.who}: ${p.why ?? ""}`).join(" "), change: "", quality: Math.min(quality, 1.5) } : { id, fail: false, why: "fine", change: "", quality: Math.max(quality, 2) };
    }
    if (id === "VARIETY") return j.variety?.ok === false ? { id, fail: true, why: j.variety.why ?? "", change: "", meals: j.variety.meals ?? [] } : { id, fail: false, why: "varied", change: "" };
    if (id === "ASK") {
      const unmet = (j.needs ?? []).filter((x) => x.met === false);
      return unmet.length ? { id, fail: true, why: unmet.map((x) => x.why ?? "").join(" "), change: "", meals: unmet.flatMap((x) => x.meals ?? []) } : { id, fail: false, why: "made", change: "" };
    }
    return { id, fail: false, why: "fine", change: "" };
  }) };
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

/** A score answer read from the score prompt (score.ts platesText): a plate fails when code found something on it, with what code
 *  found as its reason; every other plate passes (owner, 20 Dec: code finds, the scorer decides; this scorer takes code's word). */
export const scoreFound = (req: ModelRequest) => {
  // The plan scorer's prompt (testkit's default): a meal item fails when code found something on it, with what code found.
  if (req.system === SCORER_SYSTEM) return { items: scorerItems(req).map(({ id, key, text }) => {
    const found = key ? /^ {2}Code found: (.*)$/m.exec(text)?.[1] : undefined;
    return found ? { id, fail: true, why: found, change: "", quality: 0.8 } : { id, fail: false, why: "fine", change: "", quality: 3.6 };
  }) };
  const meals: { date: string; meal: string; plates: { who: string; score: number; ok: boolean; why: string }[] }[] = [];
  const text = req.user.slice(req.user.indexOf("Plates to score:"));
  for (const line of text.split("\n")) {
    const head = line.match(/^(\d{4}-\d{2}-\d{2}) (.+):$/);
    if (head) { meals.push({ date: head[1]!, meal: head[2]!, plates: [] }); continue; }
    const plate = line.match(/^ {2}- (\S+) \(/);
    if (plate && meals.length) {
      const found = line.match(/\| code found: (.*)$/);
      meals.at(-1)!.plates.push({ who: plate[1]!, score: found ? 2 : 9, ok: !found, why: found ? found[1]! : "fine" });
    }
  }
  return { meals, sessions: [], variety: { score: 8, ok: true, why: "varied", meals: [] }, needs: [] };
};

/** A score answer where every plate of the meals given fails (owner, 20 Dec: only the scorer's failures send a meal to revise). */
export const allFail = (meals: { date: string; meal: string; plates: { who: string }[] }[], why = "does not fit") => ({
  meals: meals.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => ({ who: p.who, score: 3, ok: false, why })) })),
  sessions: [], variety: { score: 8, ok: true, why: "varied", meals: [] }, needs: [],
});

/** An answer's facts as one text (round 4: the planner answers facts, the Butler writes the reply), for the tests that check
 *  what the family is told: the view, then what was saved, the notes, what is still short and the asks, each on its own. */
export function said(a: any): string {
  if (!a) return "";
  const f = a.facts ?? {};
  // still_short is one plain fact a person and target (facts.ts shortFacts, round 14); an older per-day entry reads as before.
  const short = (f.still_short ?? a.still_short ?? []).map((s: { person: string; what: string; day?: string; have: string; aim: string; fact?: string; in_the_way?: string[] }) =>
    [s.fact ?? `${s.person === "you" ? "You are" : `${s.person} is`} short of ${s.what} on ${s.day}: ${s.have}, aim ${s.aim}.`, ...(s.in_the_way ?? [])].join("\n"));
  // 5.7.0-beta.7 (stage's answers, owner 20 Dec): the plan's text is the message (before the first plan), what was kept is `kept`,
  // the planner's own questions are `confirm` (after it) or in the message, the rest is `facts`.
  // After the first plan the only message is the planner's own question (SEND_ASK), asked after the answer, as its ask was.
  const own = typeof a.instructions === "string" && a.instructions.startsWith("Send message to the family exactly as written");
  // The meals it changed or lists, one line each ("Tuesday Dinner: Phulka, Dal"), as the Butler reads them.
  const meals = [...(f.changed ?? []), ...(f.meals ?? [])].map((m: { day: string; meal: string; dishes: string }) => `${m.day} ${m.meal}: ${m.dishes}`);
  return [own ? null : a.message, ...meals, ...(a.saved ?? []), ...(a.kept?.facts ?? []), ...(f.rules ?? []), ...(f.notes ?? []), ...short, ...(a.confirm ?? []), f.failed, f.sources ?? a.sources,
    own ? a.message : null].filter(Boolean).join("\n\n");
}

/** tell, then update_plan when it answered a plan_update, as the Butler does in one turn (owner, 10 Dec): the Butler writes the
 *  change (owner, 21 Dec: plan_update carries none of its words), here what the read understood (the meals it touched, and its
 *  change, else the family's own lines, when it re-plans or names no meal) unless `write` gives it, with plan_update's fields as
 *  they are. One answer, both answers' facts together (update_plan's first) and update_plan's message when it has one. For the
 *  tests written before tell stopped re-planning for a saved change. */
export async function tellAndUpdate(k: { op: (name: string, payload?: object) => Promise<any> }, payload: object, write?: { change?: string | null; meals?: object[] }): Promise<any> {
  const told = await k.op("tell", payload);
  if (!told?.plan_update) return told;
  const p = payload as { lines?: { text: string; who?: string; from?: string }[]; butler?: string };
  const lines = (p.lines ?? []).filter((l) => !l.from && l.who !== (p.butler ?? "Butler")).map((l) => l.text);
  const meals = (lastRead.touches ?? []).filter((t) => t.keep !== "option").map(({ date, meal, want, remove }) => ({ date, meal, ...(want ? { want } : {}), ...(remove?.length ? { remove } : {}) }));
  // As tell's plan_update gave them before (owner, 21 Dec): with the meals named and no re-plan, no change words.
  const change = meals.length && !lastRead.replan ? null : lastRead.change || lines.join("\n") || null;
  const done = await k.op("update_plan", { change, meals, ...write, ...told.plan_update });
  if (!done?.ok) return { ...told, update: done };
  // What was kept travels with update_plan's answer when one was owed (owner 18 Dec): the joined answer carries it.
  const facts = done.facts || told.facts ? joinFacts(done.facts, told.facts) : undefined;
  const confirm = [...(done.confirm ?? []), ...(told.confirm ?? [])];
  return { ...told, message: [done.message, told.message].filter(Boolean).join("\n\n") || undefined, update: done, confirm,
    ...(done.kept ? { kept: done.kept, kept_say: done.kept_say } : {}), ...(facts ? { facts, facts_say: done.facts_say ?? told.facts_say } : {}) };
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
export function joinFacts(a: Record<string, unknown> = {}, b: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { ...b };
  for (const [k, v] of Object.entries(a)) out[k] = Array.isArray(v) && Array.isArray(b[k]) ? [...v, ...(b[k] as unknown[])] : v ?? b[k];
  return out;
}
