// The read's big-effect facts checked once more before they are saved (factChecks.ts), and the week question of the scores
// (score/atoms.ts askWeek): fake models answer each section by its purpose; a section not answered saves the fact as read.
import { describe, expect, it } from "bun:test";
import { CHECK_PURPOSES, CHECKS_PURPOSE, checkFacts, type CheckKind } from "./factChecks";
import { byParts, jointAsk } from "./jointCall";
import type { ModelRequest, ModelResult } from "./model";
import { askWeek, judgedOf, WEEK_PURPOSE, weekRequest, type AtomContext } from "./score/atoms";
import type { MealView } from "./score/types";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const FAILED: ModelResult = { ok: false, code: "unavailable", message: "no fake" };
type Reply = { answer: "yes" | "narrower" | "unsure"; fact?: object };
/** A fake that answers the sections of these kinds, every item alike; any other purpose fails. Counts the calls it gets. */
function fakeChecks(replies: Partial<Record<CheckKind, Reply>>) {
  const seen: ModelRequest[] = [];
  const one = async (req: ModelRequest): Promise<ModelResult> => {
    const kind = (Object.keys(CHECK_PURPOSES) as CheckKind[]).find((k) => CHECK_PURPOSES[k] === req.purpose);
    const reply = kind && replies[kind];
    if (!reply) return FAILED;
    const items = JSON.parse(req.user).items as { id: string }[];
    return ok({ items: items.map((x) => ({ id: x.id, ...reply, why: "test" })) });
  };
  const parts = byParts(one);
  return { seen, ask: async (req: ModelRequest) => { seen.push(req); return parts(req); } };
}
const deps = (ask: (req: ModelRequest) => Promise<ModelResult>, saved: Record<string, string> = {}) =>
  ({ ask, lines: ["0. a line"], task: "update" as const, savedWords: (who: string) => saved[who] ?? null });

const SKIP = { kind: "eat_out", meals: ["Dinner"], days: ["Sat", "Sun"], quote: "we eat out on weekends" };
const PERSON = { op: "add", name: "Nana", relationship: "grandfather", group: "elder", home: "usually", quote: "nana lives with us" };
const RULE = { op: "add", what: "avoid", hard: true, items: ["peanut"], quote: "no peanuts ever" };
const PROFILE = { who: "Asha", diet: "veg", allergies: [{ tag: "peanut", severity: "severe" }], never: ["mushroom"], quote: "asha is veg, peanut allergy, no mushroom" };
const PLATE = { op: "add", meal: "Lunch", frequency: "usually", parts: [{ kind: "Rice" }, { kind: "Dal" }, { kind: "Sabzi" }], quote: "lunch is rice dal sabzi" };
const STAY = { who: ["Guest"], from: "2026-12-01", to: "2026-12-14", quote: "they stay two weeks" };
const COOK = { op: "add", name: "Cook", visits: [{ days: ["Mon", "Tue"], meals: ["Lunch"] }], quote: "she comes mon and tue for lunch" };
const READ = { exceptions: [SKIP], people: [PERSON], rules: [RULE], profiles: [PROFILE], plates: [PLATE], stays: [STAY], cooks: [COOK],
  meals: [{ op: "change", name: "Lunch", skip_days: [{ day: "Sun", skip: "eaten_out" }], quote: "sunday lunch we eat out" }] };

describe("big facts checked before they are saved", () => {
  it("asks nothing for a change set with no big fact", async () => {
    const f = fakeChecks({});
    const small = { exceptions: [{ kind: "away", from: "2026-12-02", meals: ["Lunch"], quote: "away for lunch tomorrow" }],
      plates: [{ op: "add", meal: "Breakfast", frequency: "sometimes", parts: [{ kind: "Poha" }], quote: "poha sometimes" }],
      rules: [{ op: "add", what: "note", words: "less oil", quote: "less oil" }], stays: [{ who: ["X"], from: "2026-12-01", to: "2026-12-03", quote: "three days" }] };
    expect(await checkFacts(small, deps(f.ask))).toBe(small);
    expect(f.seen).toHaveLength(0);
  });

  it("asks every kind in one call, each its own section with the quote, the fact and its effect", async () => {
    const f = fakeChecks({});
    await checkFacts(READ, deps(f.ask));
    expect(f.seen).toHaveLength(1);
    expect(f.seen[0].purpose).toBe(CHECKS_PURPOSE);
    const user = JSON.parse(f.seen[0].user).sections;
    expect(Object.keys(user).sort()).toEqual(Object.values(CHECK_PURPOSES).sort());
    const skips = user[CHECK_PURPOSES.skips].items;
    expect(skips[0]).toMatchObject({ quote: SKIP.quote, fact: { kind: "eat_out", meals: ["Dinner"], days: ["Sat", "Sun"] } });
    expect(skips[0].effect).toContain("every week");
    expect(f.seen[0].system).toContain("may be wrong");
  });

  it("saves every fact as read when the answer fails or is missing", async () => {
    const f = fakeChecks({});
    expect(await checkFacts(READ, deps(f.ask))).toEqual(READ);
    const silent = async () => ok({ sections: {} });
    expect(await checkFacts(READ, deps(silent))).toEqual(READ);
    const noFact = fakeChecks({ musts: { answer: "narrower" } });
    expect(await checkFacts(READ, deps(noFact.ask))).toEqual(READ);
  });

  it("saves every fact as read on yes", async () => {
    const f = fakeChecks({ skips: { answer: "yes" }, people: { answer: "yes" }, musts: { answer: "yes" }, plates: { answer: "yes" }, stays: { answer: "yes" } });
    expect(await checkFacts(READ, deps(f.ask))).toEqual(READ);
  });

  it("skips: narrower saves the narrower fact; unsure keeps the words as a note", async () => {
    const narrow = await checkFacts(READ, deps(fakeChecks({ skips: { answer: "narrower", fact: { kind: "eat_out", meals: ["Dinner"], days: ["Sat"] } } }).ask));
    expect(narrow.exceptions).toEqual([{ kind: "eat_out", meals: ["Dinner"], days: ["Sat"], quote: SKIP.quote }]);
    expect((narrow.meals as any[])[0].skip_days).toBeUndefined();
    const unsure = await checkFacts(READ, deps(fakeChecks({ skips: { answer: "unsure" } }).ask));
    expect(unsure.exceptions).toEqual([]);
    expect((unsure.meals as any[])[0].skip_days).toBeUndefined();
    const notes = (unsure.rules as any[]).filter((r) => r.what === "note");
    expect(notes).toEqual([{ op: "add", what: "note", hard: false, quote: SKIP.quote, words: SKIP.quote, meals: ["Dinner"] },
      { op: "add", what: "note", hard: false, quote: "sunday lunch we eat out", words: "sunday lunch we eat out", meals: ["Lunch"] }]);
  });

  it("people: narrower saves the narrower person; unsure keeps them in the household's words, not created", async () => {
    const narrow = await checkFacts(READ, deps(fakeChecks({ people: { answer: "narrower", fact: { name: "Nana", relationship: "grandfather", home: "visits" } } }).ask));
    expect(narrow.people).toEqual([{ op: "add", name: "Nana", relationship: "grandfather", home: "visits", quote: PERSON.quote }]);
    const unsure = await checkFacts(READ, deps(fakeChecks({ people: { answer: "unsure" } }).ask, { house: "simple food" }));
    expect(unsure.people).toEqual([]);
    expect((unsure.profiles as any[]).find((p) => p.who === "house")).toEqual({ who: "house", quote: PERSON.quote, words: "simple food; Nana (grandfather)" });
  });

  it("musts: narrower saves the narrower rule or profile; unsure makes the rule soft and the profile's musts dislikes and words", async () => {
    const narrow = await checkFacts(READ, deps(fakeChecks({ musts: { answer: "narrower", fact: { what: "avoid", hard: true, items: ["peanut"], meals: ["Lunch"], never: ["mushroom"] } } }).ask));
    expect((narrow.rules as any[])[0]).toEqual({ op: "add", what: "avoid", hard: true, items: ["peanut"], meals: ["Lunch"], quote: RULE.quote });
    expect((narrow.profiles as any[])[0]).toEqual({ who: "Asha", never: ["mushroom"], quote: PROFILE.quote });
    const unsure = await checkFacts(READ, deps(fakeChecks({ musts: { answer: "unsure" } }).ask, { Asha: "likes it mild" }));
    expect((unsure.rules as any[])[0]).toMatchObject({ what: "avoid", hard: false, items: ["peanut"] });
    expect((unsure.profiles as any[])[0]).toEqual({ who: "Asha", quote: PROFILE.quote, dislikes: ["mushroom", "peanut"], words: "likes it mild; maybe veg" });
  });

  it("plates: narrower saves the narrower plate; unsure has it sometimes", async () => {
    const narrow = await checkFacts(READ, deps(fakeChecks({ plates: { answer: "narrower", fact: { parts: [{ kind: "Rice" }, { kind: "Dal" }], frequency: "sometimes" } } }).ask));
    expect((narrow.plates as any[])[0]).toEqual({ op: "add", meal: "Lunch", parts: [{ kind: "Rice" }, { kind: "Dal" }], frequency: "sometimes", quote: PLATE.quote });
    const unsure = await checkFacts(READ, deps(fakeChecks({ plates: { answer: "unsure" } }).ask));
    expect((unsure.plates as any[])[0]).toEqual({ ...PLATE, frequency: "sometimes" });
  });

  it("stays and visits: narrower saves the narrower stay or visits; unsure keeps the words as a note", async () => {
    const narrow = await checkFacts(READ, deps(fakeChecks({ stays: { answer: "narrower", fact: { who: ["Guest"], from: "2026-12-01", to: "2026-12-07", visits: [{ days: ["Mon"], meals: ["Lunch"] }] } } }).ask));
    expect(narrow.stays).toEqual([{ who: ["Guest"], from: "2026-12-01", to: "2026-12-07", quote: STAY.quote }]);
    expect((narrow.cooks as any[])[0]).toEqual({ op: "add", name: "Cook", visits: [{ days: ["Mon"], meals: ["Lunch"] }], quote: COOK.quote });
    const unsure = await checkFacts(READ, deps(fakeChecks({ stays: { answer: "unsure" } }).ask));
    expect(unsure.stays).toEqual([]);
    expect((unsure.cooks as any[])[0]).toEqual({ op: "add", name: "Cook", quote: COOK.quote });
    expect((unsure.rules as any[]).filter((r) => r.what === "note").map((r) => r.quote)).toEqual([STAY.quote, COOK.quote]);
  });

  it("never changes the read's own answer", async () => {
    const before = JSON.stringify(READ);
    await checkFacts(READ, deps(fakeChecks({ skips: { answer: "unsure" }, people: { answer: "unsure" }, musts: { answer: "unsure" }, plates: { answer: "unsure" }, stays: { answer: "unsure" } }).ask));
    expect(JSON.stringify(READ)).toBe(before);
  });
});

describe("the week in the family's words", () => {
  const view = (date: string, slot: string, dishes: string[]): MealView => ({ date, weekday: "Mon", slot, meal: slot, eaters: [], window: { minutes: 0, groupPrep: 0, reason: null },
    dishes: dishes.map((name) => ({ name, key: name.toLowerCase(), forPeople: [], notFor: [] })) }) as unknown as MealView;
  const ctx = (words: Record<string, string[]>): AtomContext => ({ wordsOf: (s) => words[s] ?? [], howOften: () => null, plates: () => ["their saved plate"], visitOf: () => null });
  const week = [view("2026-12-07", "Lunch", ["Rice", "Dal"]), view("2026-12-08", "Lunch", ["Pasta", "Sambar"])];

  it("is asked only with the family's words, fed by their words and the week, never by the saved plates", () => {
    expect(weekRequest(week, ctx({}))).toBeNull();
    const req = weekRequest(week, ctx({ Lunch: ["rice dal sabzi most days"] }), [{ date: "2026-12-09", meal: "Lunch", skip: "eaten_out" }])!;
    expect(req.purpose).toBe(WEEK_PURPOSE);
    const user = JSON.parse(req.user);
    expect(user.their_words).toEqual({ Lunch: ["rice dal sabzi most days"] });
    expect(user.week.map((m: { dishes: string[] }) => m.dishes)).toEqual([["Rice", "Dal"], ["Pasta", "Sambar"]]);
    expect(user.not_cooked).toHaveLength(1);
    expect(req.user).not.toContain("their saved plate");
  });

  it("its answer is a finding on the meal it names, for its plate only; no answer changes nothing", async () => {
    const c = ctx({ Lunch: ["rice dal sabzi most days"] }), cache = new Map();
    const joint = jointAsk(byParts(async (req) => (req.purpose === WEEK_PURPOSE ? ok({ off: [{ id: "1", why: "pasta with sambar is an odd pair" }] }) : FAILED)), "scores");
    const asked = askWeek(joint, week, c, cache);
    await joint.send();
    await asked;
    expect(judgedOf(week[1], week, c, cache).noticed).toEqual({ value: 0, reason: "judged: pasta with sambar is an odd pair" });
    expect(judgedOf(week[0], week, c, cache).noticed).toBeUndefined();
    expect(judgedOf(view("2026-12-08", "Lunch", ["Rice", "Sambar"]), week, c, cache).noticed).toBeUndefined();
    const none = new Map(), silent = jointAsk(async () => FAILED, "scores"), q = askWeek(silent, week, c, none);
    await silent.send();
    await q;
    expect(none.size).toBe(0);
  });
});
