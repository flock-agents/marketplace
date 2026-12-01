// Narrow checks before the read's big-effect facts are saved (exp.8): a fact that changes many meals (a skip of 3 or more meals
// or one with no dates, a new person or group named by a relation or group word, a hard rule, a diet, an allergy, a never list,
// an everyday plate of 2 or more parts, a stay of 7 days or more, a cook's visits) is shown to the model once more beside the
// family's own words and what it would do to the plan (worked out by code, a neutral observation), each kind its own section of
// ONE joint call (jointCall.ts), asked only when the change set has such a fact. The answer per fact: yes (saved as read),
// narrower (the narrower fact saved, in the same shape) or unsure (kept as context only: a hard rule soft, a skip or a stay a
// note, a person not created but kept in the household's words, a must a soft dislike or words, an everyday plate sometimes).
// A failed or missing answer saves the fact as read: nothing is ever dropped by a check.
import { NOTE_WORDS_MAX } from "./db/constants";
import { jointAsk } from "./jointCall";
import type { ModelRequest, ModelResult, ModelTask } from "./model";
import { HOUSE, isHouseWord } from "./profiles";
import { READ_SCHEMA } from "./readPrompt";
import { ruleImpact } from "./ruleImpact";

type Item = Record<string, unknown>;
export type CheckKind = "skips" | "people" | "musts" | "plates" | "stays";
export type CheckAnswer = "yes" | "narrower" | "unsure";
/** One fact to check: the family's words, the fact as it would be saved, its effect in plain words, and what a narrower or an
 *  unsure answer does to the change set. */
type Check = { kind: CheckKind; quote: string; fact: Item; effect: string; narrow: (fact: Item) => void; unsure: () => string };
/** What the checks need: the model call, the family's new lines (what a quote refers to), the words saved of a person (the
 *  household's: HOUSE), and the read's task. */
export type CheckDeps = { ask: (req: ModelRequest) => Promise<ModelResult>; lines: string[]; savedWords: (who: string) => string | null; task: ModelTask };

/** The purpose of the joint call, and of each section (a fake model answers a section by its purpose). */
export const CHECKS_PURPOSE = "update: check big facts";
export const CHECK_PURPOSES: Record<CheckKind, string> = {
  skips: "update: check meals not cooked", people: "update: check new people", musts: "update: check musts",
  plates: "update: check everyday plates", stays: "update: check stays and visits",
};
const QUESTIONS: Record<CheckKind, string> = {
  skips: "Do their words say this change to their usual meals (a meal not cooked at home or not had, someone away, guests and the like) holds as often and as widely as the fact says: which meals, which days, for whom, every week or only some dates?",
  people: "Do their words say a new person, or a group of people under one name, eats at their table as the fact says?",
  musts: "Do their words say this holds every time (a rule always kept, a diet, an allergy, a food never eaten), for these people, meals, days and foods?",
  plates: "Do their words say this whole plate, all its parts together, is had at this meal as often as the fact says?",
  stays: "Do their words say this stay (who, how long, which meals) or this cook's visits (days, meals, time) as the fact says?",
};
/** Meals of a whole day (Breakfast, Lunch and Dinner are always there): what a skip with no meals named covers. */
const DAY_MEALS = 3;
/** A skip covering this many meals or more is checked; so is a stay of this many days or more. */
export const BIG_SKIP_MEALS = 3;
export const BIG_STAY_DAYS = 7;
const EVERYDAY = ["daily", "usually"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const isObj = (v: unknown): v is Item => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const items = (v: unknown): Item[] => (Array.isArray(v) ? v.filter(isObj) : []);
const list = (xs: string[], none: string) => (xs.length ? xs.join(", ") : none);
const words = (s: string) => s.replace(/_/g, " ");
const pick = (x: Item, keys: string[]): Item => Object.fromEntries(keys.filter((k) => x[k] !== undefined).map((k) => [k, x[k]]));
/** An item's fields `keys` replaced by the narrower fact's (a field the fact leaves out is gone). */
const replace = (x: Item, fact: Item, keys: string[]) => { for (const k of keys) delete x[k]; Object.assign(x, pick(fact, keys)); };
/** The fields of a READ_SCHEMA list's items, but these. */
const fieldsOf = (key: keyof typeof READ_SCHEMA.properties, but: string[]): string[] => {
  const s = READ_SCHEMA.properties[key] as { items?: { properties?: Item } };
  return Object.keys(s.items?.properties ?? {}).filter((k) => !but.includes(k));
};
const isNew = (x: Item) => str(x.op) !== "remove" && str(x.op) !== "change";
const isSet = (x: Item) => str(x.op) !== "remove";
/** How many days a stay or a dated skip covers; null: no dates. */
function spanOf(x: Item): number | null {
  const n = Number(x.for_days);
  if (n > 0) return Math.round(n);
  const from = str(x.from), to = str(x.to);
  if (DATE.test(from) && DATE.test(to)) return Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1);
  return DATE.test(from) || isObj(x.starts) ? 1 : null;
}
const whenOf = (x: Item) => (DATE.test(str(x.from)) ? `from ${str(x.from)}${DATE.test(str(x.to)) ? ` to ${str(x.to)}` : ""}` : isObj(x.starts) ? `from ${str(x.starts.day)} (${str(x.starts.week) || "coming"} week)` : "");
/** A context-only note of the family's words (a soft rule, never a gate). */
const noteOf = (quote: string, o: { meals?: string[]; who?: string[] } = {}): Item => ({ op: "add", what: "note", hard: false, quote,
  ...(quote.split(/\s+/).length <= NOTE_WORDS_MAX ? { words: quote } : {}), ...(o.meals?.length ? { meals: o.meals } : {}), ...(o.who?.length === 1 ? { who: o.who[0] } : {}) });

/** The change set being checked: a copy of the read's answer, items gone and notes and words added as answers come. */
class ChangeSet {
  readonly json: Item;
  private readonly gone = new Set<Item>();
  constructor(read: Item, private readonly savedWords: CheckDeps["savedWords"]) { this.json = structuredClone(read); }
  list(key: string): Item[] { return items(this.json[key]); }
  drop(x: Item): void { this.gone.add(x); }
  addRule(rule: Item): void { this.json.rules = [...this.list("rules"), rule]; }
  /** A few words added to someone's profile words (the household's: HOUSE), after those the read or the store has. */
  addWords(who: string, text: string, quote: string): void {
    const same = (p: Item) => (isHouseWord(str(p.who)) ? HOUSE : str(p.who).toLowerCase()) === (isHouseWord(who) ? HOUSE : who.toLowerCase());
    let p = this.list("profiles").find(same);
    if (!p) { p = { who, quote }; this.json.profiles = [...this.list("profiles"), p]; }
    const had = str(p.words) || this.savedWords(who) || "";
    p.words = [had, text].filter(Boolean).join("; ");
  }
  done(): Item {
    for (const k of ["people", "exceptions", "stays"]) if (Array.isArray(this.json[k])) this.json[k] = this.list(k).filter((x) => !this.gone.has(x));
    return this.json;
  }
}

/** Skips: an exception of 3 or more meals or with no dates, and a meal's weekly skip days (never dated). */
function skipChecks(cs: ChangeSet): Check[] {
  const keys = fieldsOf("exceptions", ["quote"]);
  const exceptions = cs.list("exceptions").flatMap((x): Check[] => {
    const span = spanOf(x), meals = strs(x.meals), days = strs(x.days), who = strs(x.who);
    const perDay = meals.length || DAY_MEALS, count = (span ?? (days.length || 7)) * perDay;
    if (span !== null && count < BIG_SKIP_MEALS) return [];
    const when = span === null ? `${days.length ? `every ${days.join(", ")}` : "every day"}, every week, no end date` : `${span} day${span === 1 ? "" : "s"} ${whenOf(x)}`;
    return [{ kind: "skips", quote: str(x.quote), fact: pick(x, keys),
      effect: `${words(str(x.kind))}: ${list(meals, "every meal of the day")}, ${when}, for ${list(who, "everyone")}: about ${count} meals ${span === null ? "a week" : "in all"} planned so.`,
      narrow: (f) => replace(x, f, keys),
      unsure: () => { cs.drop(x); cs.addRule(noteOf(str(x.quote), { meals, who })); return "kept as a note"; } }];
  });
  const skipDays = cs.list("meals").filter((x) => isSet(x) && items(x.skip_days).length).map((x): Check => {
    const skips = items(x.skip_days);
    return { kind: "skips", quote: str(x.quote), fact: pick(x, ["name", "skip_days"]),
      effect: `${str(x.name)} not cooked at home every week on ${skips.map((d) => `${str(d.day)} (${words(str(d.skip))})`).join(", ")}: ${skips.length} meal${skips.length === 1 ? "" : "s"} a week.`,
      narrow: (f) => replace(x, f, ["skip_days"]),
      unsure: () => { delete x.skip_days; cs.addRule(noteOf(str(x.quote), { meals: [str(x.name)] })); return "kept as a note"; } };
  });
  return [...exceptions, ...skipDays];
}

/** New people or groups named by a relation or group word: a new one (no saved person, no group of theirs) with a relationship
 *  or a group label. */
function peopleChecks(cs: ChangeSet): Check[] {
  const keys = fieldsOf("people", ["quote", "op"]);
  return cs.list("people").filter((x) => isNew(x) && !str(x.same_as) && !str(x.of) && (str(x.label) || str(x.relationship))).map((x): Check => {
    const name = str(x.name), visits = str(x.home) === "visits";
    return { kind: "people", quote: str(x.quote), fact: pick(x, keys),
      effect: str(x.label) ? `"${name}" saved as one new group of people ${visits ? "who visit" : "at the table every day"}, planned for at their meals.`
        : `"${name}" saved as a new person (${str(x.relationship)}) ${visits ? "who visits" : "at the table every day"}, planned for at every meal they are at.`,
      narrow: (f) => replace(x, f, keys),
      unsure: () => { cs.drop(x); cs.addWords(HOUSE, `${name} (${str(x.relationship) || str(x.label)})`, str(x.quote)); return "not created; kept in the household's words"; } };
  });
}

/** Musts: a hard rule added or changed, and a profile's diet, allergies or never list. */
function mustChecks(cs: ChangeSet): Check[] {
  const ruleKeys = fieldsOf("rules", ["quote", "op", "id"]), mustKeys = ["diet", "allergies", "never"];
  const rules = cs.list("rules").filter((x) => isSet(x) && str(x.what) && str(x.what) !== "note" && x.hard !== false).map((x): Check => ({
    kind: "musts", quote: str(x.quote), fact: pick(x, ruleKeys),
    effect: `For ${str(x.who) || "everyone"}: ${[words(str(x.what)), strs(x.items).join(", "), str(x.to) ? `to ${str(x.to)}` : "", `at ${list(strs(x.meals), "every meal")}`,
      strs(x.days).length ? `on ${strs(x.days).join(", ")}` : "", whenOf(x)].filter(Boolean).join(" ")}, every time: no plate may break it.`,
    narrow: (f) => replace(x, f, ruleKeys),
    unsure: () => { x.hard = false; return "a soft rule"; } }));
  const profiles = cs.list("profiles").filter((x) => str(x.diet) || items(x.allergies).length || strs(x.never).length).map((x): Check => {
    const who = isHouseWord(str(x.who)) ? "every plate at home" : `${str(x.who)}'s plates`;
    const said = [str(x.diet) ? `diet ${words(str(x.diet))}` : "", items(x.allergies).length ? `kept off for an allergy: ${items(x.allergies).map((a) => str(a.tag)).join(", ")}` : "",
      strs(x.never).length ? `never: ${strs(x.never).join(", ")}` : ""].filter(Boolean);
    return { kind: "musts", quote: str(x.quote), fact: pick(x, ["who", ...mustKeys]), effect: `${who}, every meal, every day: ${said.join("; ")}.`,
      narrow: (f) => replace(x, f, mustKeys),
      unsure: () => {
        const soft = [...strs(x.never), ...items(x.allergies).map((a) => str(a.tag))].filter(Boolean);
        if (soft.length) x.dislikes = [...new Set([...strs(x.dislikes), ...soft])];
        const diet = str(x.diet);
        for (const k of mustKeys) delete x[k];
        if (diet) cs.addWords(str(x.who), `maybe ${words(diet)}`, str(x.quote));
        return "kept as dislikes and words"; } };
  });
  return [...rules, ...profiles];
}

/** Everyday plates (daily or usually) of 2 or more parts. */
function plateChecks(cs: ChangeSet): Check[] {
  const keys = ["parts", "frequency", "often", "days"];
  return cs.list("plates").filter((x) => isSet(x) && EVERYDAY.includes(str(x.frequency)) && items(x.parts).length >= 2).map((x): Check => ({
    kind: "plates", quote: str(x.quote), fact: pick(x, ["meal", ...keys]),
    effect: `${str(x.meal)}: ${items(x.parts).map((p) => str(p.kind) || str(p.from)).join(" with ")} ${str(x.frequency) === "daily" ? "every day" : "on most days"}${strs(x.days).length ? ` (${strs(x.days).join(", ")})` : ""}, all together.`,
    narrow: (f) => replace(x, f, keys),
    unsure: () => { x.frequency = "sometimes"; return "had sometimes"; } }));
}

/** Stays of 7 days or more, and a cook's visits. */
function stayChecks(cs: ChangeSet): Check[] {
  const stayKeys = fieldsOf("stays", ["quote"]);
  const stays = cs.list("stays").filter((x) => (spanOf(x) ?? 0) >= BIG_STAY_DAYS).map((x): Check => ({
    kind: "stays", quote: str(x.quote), fact: pick(x, stayKeys),
    effect: `${list(strs(x.who), "someone")} at the table for ${spanOf(x)} days ${whenOf(x)}, at ${list(strs(x.meals), "every meal")}: each of those meals planned for them.`,
    narrow: (f) => replace(x, f, stayKeys),
    unsure: () => { cs.drop(x); cs.addRule(noteOf(str(x.quote))); return "kept as a note"; } }));
  const visits = cs.list("cooks").filter((x) => isSet(x) && items(x.visits).length).map((x): Check => ({
    kind: "stays", quote: str(x.quote), fact: pick(x, ["name", "visits"]),
    effect: `${str(x.name) || "The cook"} cooks ${items(x.visits).map((v) => `${list(strs(v.meals), "the meals")} on ${list(strs(v.days), "every day")}${str(v.at) ? ` at ${str(v.at)}` : ""}`).join("; ")}, every week: those meals planned for the cook's time.`,
    narrow: (f) => replace(x, f, ["visits"]),
    unsure: () => { delete x.visits; cs.addRule(noteOf(str(x.quote))); return "visits kept as a note"; } }));
  return [...stays, ...visits];
}

/** The big-effect facts of a change set, each with its section. */
function bigFacts(cs: ChangeSet): Check[] {
  return [...skipChecks(cs), ...peopleChecks(cs), ...mustChecks(cs), ...plateChecks(cs), ...stayChecks(cs)];
}

/** The tier of the big-fact checks (owner, exp.9: the best model for every check cost too much). */
export const FACT_CHECK_TIER: ModelRequest["tier"] = "balanced";
const ANSWER_ITEM = (fact: object) => ({ type: "object", required: ["id", "answer"], properties: { id: { type: "string" },
  answer: { type: "string", enum: ["yes", "narrower", "unsure"] }, fact, why: { type: "string" } } });
/** One section's question: its kind's instructions, its facts with ids, the family's lines. */
export function checkRequest(kind: CheckKind, checks: Check[], o: Pick<CheckDeps, "lines" | "task">): ModelRequest {
  return { tier: FACT_CHECK_TIER, task: o.task, purpose: CHECK_PURPOSES[kind], maxTokens: Math.max(2000, 400 * checks.length),
    system: [
      "The family's new lines were read into facts to save for their meal plan. Each item gives the family's words it was read from (quote), the fact as it would be saved (fact) and what saving it would do to their plan (effect).",
      QUESTIONS[kind],
      "`effect` is an automatic observation worked out by code from the fact, not a rule. Code may be wrong about it. Judge only by the family's own words (quote, and lines for what it refers to).",
      "Answer each item: yes (their words say the fact as it is); narrower (their words say less: fewer meals, days or people, a shorter time, fewer foods, a softer rule; give the narrower fact in fact, in the same shape); unsure (their words do not clearly say it).",
      "Answer {items:[{id, answer, fact (narrower only), why: a few plain words}]}, every id once.",
    ].join("\n"),
    schema: { type: "object", required: ["items"], properties: { items: { type: "array", items: ANSWER_ITEM({ type: "object" }) } } },
    user: JSON.stringify({ lines: o.lines, items: checks.map((c, i) => ({ id: String(i), quote: c.quote, fact: c.fact, effect: c.effect })) }) };
}

/** A section's answer per fact: yes, narrower (with its fact) or unsure; null where it gave none (saved as read). */
export function readAnswers(checks: Check[], r: ModelResult): ({ answer: CheckAnswer; fact?: Item } | null)[] {
  const rows = r.ok && isObj(r.json) ? items(r.json.items) : [];
  return checks.map((_, i) => {
    const a = rows.find((x) => str(x.id) === String(i));
    if (!a || !["yes", "narrower", "unsure"].includes(str(a.answer))) return null;
    if (a.answer === "narrower") return isObj(a.fact) ? { answer: "narrower", fact: a.fact } : null;
    return { answer: a.answer as CheckAnswer };
  });
}

/** The read's change set with its big-effect facts checked (one joint call, none when it has no such fact): each saved as
 *  read, narrower or as context, as answered; one not answered is saved as read. */
export async function checkFacts(read: Item, deps: CheckDeps): Promise<Item> {
  const cs = new ChangeSet(read, deps.savedWords);
  const checks = bigFacts(cs);
  if (!checks.length) return read;
  const joint = jointAsk(deps.ask, CHECKS_PURPOSE);
  const kinds = [...new Set(checks.map((c) => c.kind))];
  const asked = kinds.map((k) => { const cs_ = checks.filter((c) => c.kind === k); return { checks: cs_, answer: joint.ask(checkRequest(k, cs_, deps)) }; });
  await joint.send();
  for (const s of asked) {
    const r = await s.answer, answers = readAnswers(s.checks, r);
    if (answers.some((a) => !a)) ruleImpact({ stage: "read", rule: "check.unanswered", quote: s.checks[0].kind, before: answers.filter((a) => !a).length, after: r.ok ? "saved as read" : r.code, effect: "added" });
    for (const [i, a] of answers.entries()) {
      const c = s.checks[i];
      if (!a || a.answer === "yes") continue;
      const after = a.answer === "narrower" ? (c.narrow(a.fact!), a.fact) : c.unsure();
      ruleImpact({ stage: "read", rule: `check.${a.answer}`, quote: c.quote, before: c.fact, after, effect: "changed" });
    }
  }
  return cs.done();
}
