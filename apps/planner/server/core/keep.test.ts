// This time, from now on, or ask (family-b, 8 Dec, Manish). "just make steamed rice for dad on saturday…" changed this
// Saturday and was also saved as a standing rule on dad, and nobody was told. Each request is read as this time, from now on, or
// unclear; code saves a standing need only for "from now on", asks one question with two options when unclear, and says in one
// plain line which it was. Written from the family's words, before the prompt was changed.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { allPass, fakeModel, tellAndUpdate } from "./fakeModel.fixture";
import { changedSlotLines, FIRST_PLAN_CLOSE, firstPlanMessage, choiceFor, groupSaved, keepLine, recapText, savedLine, pairingLine, savedRules, savedRulesText, settleChoice } from "./keep";
import { PLAN_FITS } from "./cycle";
import { READ_SCHEMA } from "./read";
import { library } from "../db/schema";
import { addOption, listOptions } from "../dishBook";
import { hardNeedBreaks, pairingParts } from "./loop";
import { planPrompt } from "./plan";

const SAT = "2026-12-12", FRI = "2026-12-11";
const MANISH = "just make steamed rice for dad on saturday. No need for egg curry and separate egg, since the satti soru already has egg in it.";
const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, "../../evals/families/family-b.json"), "utf8"));

async function familyB(model: ReturnType<typeof fakeModel>, clock: { now: Date }, friday = false) {
  const k = await boot({ model, now: () => clock.now });
  const f = fixture();
  // Only Saturday is planned in the fixture; a Friday copy for "Fridays are always rolls".
  const plans = friday ? [...f.plans, ...f.plans.map((m: any) => ({ ...m, date: FRI }))] : f.plans;
  k.planner.week.households.save({ household: { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars }, setup: f.setup }, "fixture");
  k.planner.week.plans.save(plans, "fixture");
  return k;
}
const tuesday = () => ({ now: new Date("2026-12-08T12:00:00+05:30") });
const ids = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
const BASE = ["Egg Satti Soru", "Moong dal", "Aloo fry"];
const planned = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [], plates: [
  { who: "self", dishes: BASE }, { who: "son", dishes: BASE }, { who: "husband", dishes: BASE },
  { who: "father-in-law", dishes: ["Steamed rice", "Moong dal", "Aloo fry"] }, { who: "father", dishes: ["Steamed rice", "Moong dal", "Aloo fry"] }] })) });
const RICE_TOUCH = { date: SAT, meal: "Lunch", want: "steamed rice for father-in-law; no egg curry, no boiled eggs", remove: [] };
const DAD_NEED = { node: "father-in-law", text: "steamed rice for father on Saturdays", meals: ["Lunch"], days: "Saturdays", hard: false };
const readOf = (keep: string, needs: object[] = [], touch: object = RICE_TOUCH) =>
  ({ touches: [{ ...touch, keep }], answered: [], saved: [], needs: { upsert: needs } });
const nothing = { touches: [], answered: [], saved: [] };
const needsOf = (k: Awaited<ReturnType<typeof familyB>>, id: string) => k.planner.week.households.load().household.tree.find((n) => n.id === id)?.needs ?? [];
const model = (reads: object[]) => fakeModel({ read: reads, plan: [planned], revise: [planned], score: [allPass([])], reply: [{ message: "Saturday lunch: steamed rice for dad.", question: "" }] });

describe("keep.ts", () => {
  it("the touch's keep is in the read's schema, with the four kinds", () => {
    const keep = (READ_SCHEMA as any).properties.touches.items.properties.keep;
    expect(keep.enum).toEqual(["this_time", "from_now", "option", "unclear"]);
  });
  it("keepLine words each kind exactly", () => {
    expect(keepLine({ keep: "this_time", weekday: "Saturday", meal: "Lunch" })).toBe("Changed this Saturday only.");
    expect(keepLine({ keep: "this_time", weekday: "Saturday", meal: "Lunch", saved: true })).toBe("Saved for this Saturday only.");
    expect(keepLine({ keep: "from_now", weekday: "Friday", meal: "Lunch" })).toBe("Saved: every Friday from now on.");
    expect(keepLine({ keep: "option", weekday: "Saturday", meal: "Lunch" })).toBe("Added to your Saturday lunch options.");
  });
  it("choiceFor gives the two buttons; settleChoice matches a button, anything else is once", () => {
    const options = choiceFor({ ...RICE_TOUCH, keep: "unclear" }, "Saturday");
    expect(options).toEqual(["Just this Saturday", "Every Saturday"]);
    const c = { question: "Just this Saturday, or every Saturday?", options, need: DAD_NEED, asked: "2026-12-08T06:30:00.000Z" };
    const r = {} as any;
    expect(settleChoice(c, [{ who: "Manish", text: "Every Saturday" }], r)).toBe("always");
    expect(settleChoice(c, [{ who: "Manish", text: "every saturday please" }], r)).toBe("always");
    expect(settleChoice(c, [{ who: "Manish", text: "Just this Saturday" }], r)).toBe("once");
    expect(settleChoice(c, [{ who: "Manish", text: "ok what's for dinner" }], r)).toBe("once");
  });
});

describe("Manish's Saturday: this time, from now on, or asked", () => {
  it("\"just make steamed rice for dad on saturday\" changes this Saturday only", async () => {
    const m = model([readOf("this_time")]);
    const k = await familyB(m, tuesday());
    const before = needsOf(k, "father-in-law").length;
    const r: any = await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "father-in-law").length).toBe(before);
    // The kept line ends the reply, above the Week page link, which is always last (owner, 10 Dec): saved, not "Changed" (tell no longer changes it).
    expect(String(r.message).trim().replace(/\n*\[Week page\]\([^)]*\)$/, "").endsWith("Saved for this Saturday only.")).toBe(true);
  });

  it("the model saves a need for a this_time touch (the live failure): code drops it, nothing standing saved", async () => {
    const m = model([readOf("this_time", [DAD_NEED])]);
    const k = await familyB(m, tuesday());
    const before = JSON.stringify(k.planner.week.households.load().household.tree.map((n) => n.needs));
    const r: any = await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(JSON.stringify(k.planner.week.households.load().household.tree.map((n) => n.needs))).toBe(before);
    expect(String(r.message)).not.toContain("from now on");
  });

  it("\"Fridays are always rolls\" is from now on: the need is saved and the line says so", async () => {
    const need = { node: "household", text: "Fridays are always rolls", meals: ["Lunch"], days: "Fridays", hard: false };
    const m = model([readOf("from_now", [need], { date: FRI, meal: "Lunch", want: "rolls", remove: [] })]);
    const k = await familyB(m, tuesday(), true);
    const r: any = await tellAndUpdate(k, { lines: [{ text: "Fridays are always rolls", who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "household").some((n) => /rolls/i.test(n.text) && /fri/i.test(n.days ?? ""))).toBe(true);
    expect(String(r.message).trim().endsWith("Saved: every Friday from now on.")).toBe(true);
  });

  it("unclear asks with two options; the meal changes now; \"Every Saturday\" saves the need", async () => {
    const m = model([readOf("unclear", [DAD_NEED]), nothing]);
    const k = await familyB(m, tuesday());
    const before = needsOf(k, "father-in-law").length;
    const r: any = await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(m.purposes()).toContain("plan");
    const lunch = k.planner.week.plans.list(SAT, SAT).find((x) => x.meal === "Lunch")!;
    expect(lunch.plates.find((p) => p.who === "father-in-law")!.dishes).toContain("Steamed rice");
    expect(needsOf(k, "father-in-law").length).toBe(before);
    expect(k.planner.week.households.load().setup.choice?.options).toEqual(["Just this Saturday", "Every Saturday"]);
    expect(r.question).toBe("Just this Saturday, or every Saturday?");
    expect(r.options).toEqual(["Just this Saturday", "Every Saturday"]);
    const r2: any = await tellAndUpdate(k, { lines: [{ text: "Every Saturday", who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "father-in-law").some((n) => /steamed rice/i.test(n.text))).toBe(true);
    expect(k.planner.week.households.load().setup.choice ?? null).toBeNull();
    expect(String(r2.message ?? "")).toContain("Saved: every Saturday from now on.");
  });

  it("unclear, then a reply that is no choice: this time only, nothing saved", async () => {
    const m = model([readOf("unclear", [DAD_NEED]), { ...nothing, plan_question: "what's for dinner" }]);
    const k = await familyB(m, tuesday());
    const before = needsOf(k, "father-in-law").length;
    await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    await tellAndUpdate(k, { lines: [{ text: "ok what's for dinner", who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "father-in-law").length).toBe(before);
    expect(k.planner.week.households.load().setup.choice ?? null).toBeNull();
  });

  it("the choice answered after the Saturday passed: the need is saved, past rows are not planned again", async () => {
    const clock = tuesday();
    const m = model([readOf("unclear", [DAD_NEED]), nothing]);
    const k = await familyB(m, clock);
    await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    const saturday = JSON.stringify(k.planner.week.plans.list(SAT, SAT));
    const plansBefore = m.purposes().filter((p) => p === "plan" || p === "revise").length;
    clock.now = new Date("2026-12-13T10:00:00+05:30");
    await tellAndUpdate(k, { lines: [{ text: "Every Saturday", who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "father-in-law").some((n) => /steamed rice/i.test(n.text))).toBe(true);
    expect(JSON.stringify(k.planner.week.plans.list(SAT, SAT))).toBe(saturday);
    const after = m.calls.filter((c) => c.purpose === "plan" || c.purpose === "revise").slice(plansBefore);
    expect(after.some((c) => c.user.includes(`${SAT}|`))).toBe(false);
  });
});

describe("a standing need saved with no touch is still said", () => {
  it("\"Fridays are always rolls\" read as a need only (no touch): saved, and the line says so", async () => {
    const need = { node: "household", text: "Fridays are always rolls", meals: ["Lunch"], days: "Fridays", hard: false };
    const m = model([{ touches: [], answered: [], saved: [], needs: { upsert: [need] } }]);
    const k = await familyB(m, tuesday(), true);
    const r: any = await tellAndUpdate(k, { lines: [{ text: "Fridays are always rolls", who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "household").some((n) => /rolls/i.test(n.text))).toBe(true);
    expect(String(r.message ?? "")).toContain("Saved: every Friday from now on.");
  });
});

describe("fix round 1", () => {
  it("a this-time touch never holds back a hard Saturday need on another person (mum's fast)", async () => {
    const fast = { node: "self", text: "fasts on Saturdays till evening", meals: ["Breakfast", "Lunch"], days: "Saturdays", hard: true };
    const m = model([readOf("this_time", [DAD_NEED, fast])]);
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: "just rice for dad this Saturday, and mum fasts on Saturdays", who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "self").some((n) => /fast/i.test(n.text) && n.hard)).toBe(true);
    expect(needsOf(k, "father-in-law").some((n) => /steamed rice/i.test(n.text))).toBe(false);
  });
  it("a need for every meal (meals []) is not taken for a this-time touch's meal", async () => {
    const all = { node: "son", text: "no sugar on Saturdays", meals: [], days: "Saturdays", hard: false };
    const m = model([readOf("this_time", [all])]);
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "son").some((n) => /no sugar/i.test(n.text))).toBe(true);
  });
  it("an unclear ask whose plan fails still sends the question with its options; confirm does not repeat it", async () => {
    const m = fakeModel({ read: [readOf("unclear", [DAD_NEED])] });
    const k = await familyB(m, tuesday());
    await k.planner.week.households.save({ ...k.planner.week.households.load(), setup: { ...k.planner.week.households.load().setup, doneAt: "2026-12-07T00:00:00Z" } }, "test");
    const r: any = await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(k.planner.week.households.load().setup.choice?.options).toEqual(["Just this Saturday", "Every Saturday"]);
    expect(r.question).toBe("Just this Saturday, or every Saturday?");
    expect(r.options).toEqual(["Just this Saturday", "Every Saturday"]);
    expect(r.confirm).toEqual([]);
  });
  it("the saved line is worded from the saved need's weekday, not the touch's", async () => {
    const need = { node: "household", text: "Fridays are always rolls", meals: ["Lunch"], days: "Fridays", hard: false };
    const m = model([readOf("from_now", [need], { date: SAT, meal: "Lunch", want: "rolls", remove: [] })]);
    const k = await familyB(m, tuesday(), true);
    const r: any = await tellAndUpdate(k, { lines: [{ text: "Fridays are always rolls", who: "Manish", relation: "husband" }] });
    expect(String(r.message ?? "")).toContain("Saved: every Friday from now on.");
    expect(String(r.message ?? "")).not.toContain("every Saturday");
  });
});

// Options (Task 7): an option goes on the dish list (a library row), never a household need, and the line is worded from what
// was saved. The fixture's household still holds the live failure ("Egg Satti Soru as an option for Saturday lunch", a need);
// these runs start without it.
describe("an option goes on the dish list", () => {
  const ADD = "Add this rice for Saturday lunch option";
  const SATTI = { dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], every_days: null, quote: ADD };
  const SATTI_NEED = { node: "household", text: "Egg Satti Soru as an option for Saturday lunch", meals: ["Lunch"], days: "Saturdays", hard: false, scope: "range", said: { quote: "Add Egg Satti Soru (that reel's rice) as a Saturday lunch option.", by: "Manish" } };
  const optionRead = (extra: object = {}) => ({ touches: [], answered: [], saved: [], options: [SATTI], ...extra });
  const withoutOption = (k: Awaited<ReturnType<typeof familyB>>) => {
    const s = k.planner.week.households.load();
    const tree = s.household.tree.map((n) => ({ ...n, needs: n.needs.filter((x) => !/satti soru/i.test(x.text)) }));
    k.planner.week.households.save({ ...s, household: { ...s.household, tree } }, "test");
  };
  const allNeedTexts = (k: Awaited<ReturnType<typeof familyB>>) => k.planner.week.households.load().household.tree.flatMap((n) => n.needs.map((x) => `${n.id}: ${x.text}`));
  const row = (k: Awaited<ReturnType<typeof familyB>>) => k.kit.db.select().from(library).all().find((r) => r.key === "egg satti soru");

  it("\"Add this rice for Saturday lunch option\" is an option, not a rule", async () => {
    const m = model([optionRead()]);
    const k = await familyB(m, tuesday());
    withoutOption(k);
    const before = allNeedTexts(k);
    const r: any = await tellAndUpdate(k, { lines: [{ text: ADD, who: "Manish", relation: "husband" }] });
    expect(row(k)).toMatchObject({ slot: "Lunch", frequency: "every:14d", said: ADD });
    expect(JSON.parse(row(k)!.days!)).toEqual(["Sat"]);
    expect(allNeedTexts(k)).toEqual(before);
    expect(String(r.message ?? "")).toContain("Added to your Saturday lunch options.");
  });

  it("the read also writes the option as a need (the live failure): code drops it, the read's check cannot add it back", async () => {
    const m = fakeModel({ read: [optionRead({ needs: { upsert: [SATTI_NEED] } })], verify: [{ needs: { upsert: [SATTI_NEED] } }],
      plan: [planned], revise: [planned], score: [allPass([])], reply: [{ message: "ok", question: "" }] });
    const k = await familyB(m, tuesday());
    withoutOption(k);
    const before = allNeedTexts(k);
    await tellAndUpdate(k, { lines: [{ text: ADD, who: "Manish", relation: "husband" }] });
    expect(allNeedTexts(k)).toEqual(before);
    expect(row(k)?.frequency).toBe("every:14d");
  });

  it("an option touch saves no need either, and its line comes from the saved option", async () => {
    const touch = { date: SAT, meal: "Lunch", want: "Egg Satti Soru as an option", remove: [], keep: "option" };
    const m = model([optionRead({ touches: [touch], needs: { upsert: [SATTI_NEED] } })]);
    const k = await familyB(m, tuesday());
    withoutOption(k);
    const before = allNeedTexts(k);
    const r: any = await tellAndUpdate(k, { lines: [{ text: ADD, who: "Manish", relation: "husband" }] });
    expect(allNeedTexts(k)).toEqual(before);
    expect(String(r.message ?? "")).toContain("Added to your Saturday lunch options.");
    expect(String(r.message ?? "")).not.toContain("Changed this Saturday only.");
  });

  it("an option touch with no option the read gave: nothing saved, nothing claimed", async () => {
    const touch = { date: SAT, meal: "Lunch", want: "Egg Satti Soru as an option", remove: [], keep: "option" };
    const m = model([{ touches: [touch], answered: [], saved: [] }]);
    const k = await familyB(m, tuesday());
    withoutOption(k);
    const r: any = await tellAndUpdate(k, { lines: [{ text: ADD, who: "Manish", relation: "husband" }] });
    expect(row(k)?.frequency ?? null).toBeNull();
    expect(String(r.message ?? "")).not.toContain("options.");
  });

  it("\"khichdi sometimes on Sundays\" is an option for Sunday", async () => {
    const said = "khichdi sometimes on Sundays";
    const m = model([optionRead({ options: [{ dish: "Khichdi", meal: "Dinner", weekdays: ["Sun"], every_days: null, quote: said }] })]);
    const k = await familyB(m, tuesday());
    const before = allNeedTexts(k);
    const r: any = await tellAndUpdate(k, { lines: [{ text: said, who: "Lata", relation: "self" }] });
    const kh = k.kit.db.select().from(library).all().find((x) => x.key === "khichdi");
    expect(kh).toMatchObject({ slot: "Dinner", frequency: "every:14d", said });
    expect(JSON.parse(kh!.days!)).toEqual(["Sun"]);
    expect(allNeedTexts(k)).toEqual(before);
    expect(String(r.message ?? "")).toContain("Added to your Sunday dinner options.");
  });

  it("a due option is shown on its meal in the week's plan, and only there", async () => {
    const plain = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: ["Phulka", "Moong dal"], plates: [{ who: "household", dishes: ["Phulka", "Moong dal"] }] })) });
    const m = fakeModel({ read: [optionRead()], plan: [plain], revise: [plain], score: [allPass([])], reply: [{ message: "Here is the week.", question: "" }] });
    const k = await familyB(m, tuesday());
    withoutOption(k);
    await tellAndUpdate(k, { lines: [{ text: ADD, who: "Manish", relation: "husband" }] });
    const block = (prompt: string, id: string) => prompt.split(`- ${id}\n`)[1]?.split(/\n- \d{4}-/)[0] ?? "";
    // The fixture's Saturday 12 Dec lunch has Egg Satti Soru: not due on the 19th, due on the 26th, on Saturday lunch only.
    await k.op("plan", { week_start: "2026-12-14" });
    const week1 = m.calls.filter((c) => c.purpose === "plan").at(-1)!.user;
    expect(block(week1, "2026-12-19|Lunch")).toContain("eating:");
    expect(week1).not.toContain("an option for this meal");
    await k.op("plan", { week_start: "2026-12-21" });
    const week2 = m.calls.filter((c) => c.purpose === "plan").at(-1)!.user;
    expect(block(week2, "2026-12-26|Lunch")).toContain("an option for this meal, due: Egg Satti Soru");
    expect(block(week2, "2026-12-25|Lunch")).not.toContain("an option for this meal");
    expect(block(week2, "2026-12-26|Dinner")).not.toContain("an option for this meal");
  });
});

describe("fix round 1: options", () => {
  const ADD = "Add this rice for Saturday lunch option";
  const BUTLER = "That reel is Egg Satti Soru, a clay-pot egg rice";
  const satti = (extra: object = {}) => ({ dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], every_days: null, quote: ADD, ...extra });
  const read = (options: object[], extra: object = {}) => ({ touches: [], answered: [], saved: [], options, ...extra });
  const rows = (k: Awaited<ReturnType<typeof familyB>>) => k.kit.db.select().from(library).all();
  const row = (k: Awaited<ReturnType<typeof familyB>>) => rows(k).find((r) => r.key === "egg satti soru");
  const tell = (k: Awaited<ReturnType<typeof familyB>>, text: string, chat: object[] = []) =>
    tellAndUpdate(k, { lines: [...chat, { text, who: "Manish", relation: "husband" }] });

  it("a quote that is the assistant's words is never saved as the family's: their own line is", async () => {
    const k = await familyB(model([read([satti({ quote: BUTLER })])]), tuesday());
    await tell(k, ADD, [{ text: `${BUTLER}. Want me to do anything with it?`, who: "Assistant" }]);
    expect(row(k)?.said).toBe(ADD);
  });

  it("a paraphrase is never saved as the family's words: their own line is", async () => {
    const k = await familyB(model([read([satti({ quote: "Add Egg Satti Soru as a Saturday lunch option" })])]), tuesday());
    await tell(k, ADD);
    expect(row(k)?.said).toBe(ADD);
  });

  it("\"…but dad doesn't have Satti Soru\": the option is saved and dad's need stays", async () => {
    const line = "Add Satti Soru as a Saturday lunch option, but dad doesn't have Satti Soru";
    const dad = { node: "father-in-law", text: "Dad doesn't have Satti Soru", meals: ["Lunch"], days: "Saturdays", hard: false, scope: "plate", said: { quote: "dad doesn't have Satti Soru", by: "Manish" } };
    const k = await familyB(model([read([{ dish: "Satti Soru", meal: "Lunch", weekdays: ["Sat"], every_days: null, quote: line }], { needs: { upsert: [dad] } })]), tuesday());
    await tell(k, line);
    expect(needsOf(k, "father-in-law").some((n) => /doesn't have satti soru/i.test(n.text))).toBe(true);
    expect(rows(k).find((r) => r.key === "satti soru")?.frequency).toBe("every:14d");
  });

  it("the line is worded from the row as saved: an any-day lunch option stays any day", async () => {
    const k = await familyB(model([read([satti()])]), tuesday());
    addOption(k.kit.db, { dish: "Egg Satti Soru", meal: "Lunch", weekdays: [], everyDays: null, said: "satti soru at lunch now and then" }, "Manish");
    const r: any = await tell(k, ADD);
    expect(row(k)?.days ?? null).toBeNull();
    expect(String(r.message ?? "")).toContain("Added to your lunch options.");
    expect(String(r.message ?? "")).not.toContain("Saturday lunch options");
  });

  it("an option for a meal the household does not have is not saved and not claimed", async () => {
    const k = await familyB(model([read([satti({ meal: "Brunch" })])]), tuesday());
    const r: any = await tell(k, ADD);
    expect(row(k)).toBeUndefined();
    expect(String(r.message ?? "")).not.toContain("options.");
  });

  it("the meal is saved under the household's own name for it", async () => {
    const k = await familyB(model([read([satti({ meal: "lunch" })])]), tuesday());
    const r: any = await tell(k, ADD);
    expect(row(k)?.slot).toBe("Lunch");
    expect(String(r.message ?? "")).toContain("Added to your Saturday lunch options.");
  });
});

// Pairings and saved rules (Task 8). "since the satti soru already has egg in it" ties what goes with the dish to the dish: a
// household need with when, asked about like any unclear standing need, and worded back in code. What is saved for a day can be
// listed, with the family's own words, and removed by its number.
describe("what goes with a dish travels with it", () => {
  const PAIRING = { node: "household", text: "When there is Egg Satti Soru, no egg curry or boiled eggs, and steamed rice for Appa", meals: ["Lunch"],
    hard: false, scope: "plate", when: ["satti soru"], said: { quote: "since the satti soru already has egg in it", by: "Manish" } };
  const pairings = (k: Awaited<ReturnType<typeof familyB>>) => needsOf(k, "household").filter((n) => (n.when ?? []).some((w) => /satti soru/i.test(w)));

  it("the pairing is saved with the dish: asked first, saved on \"Every time\", worded from the tree", async () => {
    const m = model([readOf("unclear", [PAIRING]), nothing]);
    const k = await familyB(m, tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(pairings(k)).toEqual([]);
    expect(r.question).toBe("Just this Saturday, or every time Egg Satti Soru is made?");
    expect(r.options).toEqual(["Just this Saturday", "Every time"]);
    expect(String(r.message ?? "")).not.toContain("Changed this Saturday only.");
    const r2: any = await tellAndUpdate(k, { lines: [{ text: "Every time", who: "Manish", relation: "husband" }] });
    expect(pairings(k).map((n) => n.text)).toEqual([PAIRING.text]);
    expect(k.planner.week.households.load().setup.choice ?? null).toBeNull();
    expect(String(r2.message ?? "")).toContain("Saved: whenever Egg Satti Soru is made, no egg curry or boiled eggs, and steamed rice for dad.");
  });

  it("a pairing read with a this-time touch is never saved silently: it is asked", async () => {
    const m = model([readOf("this_time", [PAIRING]), { ...nothing, plan_question: "what's for dinner" }]);
    const k = await familyB(m, tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(pairings(k)).toEqual([]);
    expect(r.options).toEqual(["Just this Saturday", "Every time"]);
    await tellAndUpdate(k, { lines: [{ text: "ok what's for dinner", who: "Manish", relation: "husband" }] });
    expect(pairings(k)).toEqual([]);
  });

  it("a quote that is the Butler's paraphrase is replaced with the family line's shortest span naming the dish", async () => {
    const said = { quote: "Satti Soru already contains egg, so skip the egg curry", by: "Manish" };
    const m = model([readOf("from_now", [{ ...PAIRING, said }])]);
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: "That rice already has egg, want me to drop the egg curry?", who: "Assistant" }, { text: MANISH, who: "Manish", relation: "husband" }] });
    expect(pairings(k).map((n) => n.said)).toMatchObject([{ quote: "since the satti soru already has egg in it", by: "Manish" }]);
  });

  it("the Butler's own words as the quote are replaced the same way", async () => {
    const butler = "That rice already has egg";
    const m = model([readOf("from_now", [{ ...PAIRING, said: { quote: butler, by: "Manish" } }])]);
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: `${butler}, want me to drop the egg curry?`, who: "Assistant" }, { text: MANISH, who: "Manish", relation: "husband" }] });
    expect(pairings(k).map((n) => n.said.quote)).toEqual(["since the satti soru already has egg in it"]);
  });

  it("code keeps a pairing's \"no X\" off every plate of a meal with the dish, and only there", () => {
    const h = { ...fixture(), tree: fixture().tree.map((n: any) => (n.id === "household" ? { ...n, needs: [...n.needs, { ...PAIRING, id: "satti-pairing" }] } : n)) };
    const meal = (dishes: string[]) => ({ date: "2026-12-26", meal: "Lunch", status: "cook" as const, dishes, plates: [{ who: "self", dishes }, { who: "son", dishes: [...dishes, "One boiled egg"] }] });
    const breaks = hardNeedBreaks([meal(["Egg Satti Soru", "Egg curry"])], h);
    expect(breaks.some((b) => /Egg curry/.test(b) && /Lata/.test(b))).toBe(true);
    expect(breaks.some((b) => /One boiled egg/.test(b) && /Yash/.test(b))).toBe(true);
    expect(hardNeedBreaks([meal(["Jeera rice", "Egg curry"])], h)).toEqual([]);
  });

  it("a due option's pairing goes with it into the plan, with who it names", () => {
    const h = { ...fixture(), tree: fixture().tree.map((n: any) => (n.id === "household" ? { ...n, needs: [...n.needs, { ...PAIRING, id: "satti-pairing" }] } : n)) };
    const p = planPrompt({ household: h, today: "2026-12-20", targets: [{ date: "2026-12-26", meal: "Lunch", options: ["Egg Satti Soru"] }, { date: "2026-12-26", meal: "Dinner" }],
      fixed: [], history: [], dishNotes: [], newDishesPerWeek: 0 });
    const lunch = p.user.split("- 2026-12-26|Lunch\n")[1].split("\n- 2026-12-26|Dinner")[0];
    expect(lunch).toContain("goes with Egg Satti Soru");
    expect(lunch).toContain(PAIRING.text);
    expect(lunch).toContain("Appa is father-in-law");
    expect(p.user.split("- 2026-12-26|Dinner\n")[1]).not.toContain("goes with");
  });
});

describe("saved rules can be seen and undone", () => {
  const ADD = "Add this rice for Saturday lunch option";
  const PAIRING = { id: "satti-pairing", text: "When there is Egg Satti Soru, no egg curry or boiled eggs, and steamed rice for Appa", meals: ["Lunch"], days: null,
    hard: false, scope: "plate" as const, when: ["satti soru"], said: { quote: "since the satti soru already has egg in it", by: "Manish", on: "2026-12-08" } };
  /** family-b after part 6: the live failure's option need gone, the option on the dish list, the pairing on the household. */
  async function afterPart6(m: ReturnType<typeof fakeModel>) {
    const k = await familyB(m, tuesday());
    const s = k.planner.week.households.load();
    const tree = s.household.tree.map((n) => ({ ...n, needs: [...n.needs.filter((x) => !/satti soru/i.test(x.text)), ...(n.id === "household" ? [PAIRING] : [])] }));
    k.planner.week.households.save({ ...s, household: { ...s.household, tree } }, "test");
    addOption(k.kit.db, { dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], everyDays: null, said: ADD }, "Manish");
    return k;
  }
  const RULES_READ = { ...nothing, rules_asked: { weekday: "Saturday", meal: null }, plan_question: "what is saved for Saturdays" };
  const REPLY = "Here is what I remember for Saturdays: lots of eggs.";
  const rulesModel = (more: object[] = []) => fakeModel({ read: [RULES_READ, ...more], plan: [planned], revise: [planned], score: [allPass([])], reply: [{ message: REPLY, question: "" }] });

  it("savedRulesText lists the day's options and rules, each with the family's words, numbered, ending \"Say which to remove.\"", async () => {
    const k = await afterPart6(rulesModel());
    const h = k.planner.week.households.load().household;
    const text = savedRulesText(h, listOptions(k.kit.db), { weekday: "Saturday", meal: null });
    const lines = text.split("\n");
    expect(lines[0]).toBe("Saved for Saturdays:");
    expect(lines[1]).toBe(`1. Egg Satti Soru, an option for Saturday lunch: "${ADD}"`);
    expect(text).toContain(`. ${PAIRING.text}: "${PAIRING.said.quote}"`);
    expect(text).toContain('Egg curry for lunch on weekends: "You can suggest egg curry for lunch on weekends too"');
    expect(text).not.toContain("Dal about once a week");
    expect(lines.at(-1)).toBe("Say which to remove.");
    lines.slice(1, -1).forEach((l, n) => expect(l.startsWith(`${n + 1}. `)).toBe(true));
    // A meal asked narrows it; nothing saved says so.
    expect(savedRulesText(h, listOptions(k.kit.db), { weekday: "Saturday", meal: "Dinner" })).not.toContain("Satti Soru");
    expect(savedRulesText(h, [], { weekday: "Tuesday", meal: "Dinner" })).toBe("Nothing is saved for Tuesday dinner.");
  });

  it("\"what have you saved for Saturdays?\" is answered from code, not the model's words, and kept to remove from", async () => {
    const m = rulesModel();
    const k = await afterPart6(m);
    const before = JSON.stringify(k.planner.week.households.load().household);
    const r: any = await tellAndUpdate(k, { lines: [{ text: "what have you saved for Saturdays?", who: "Manish", relation: "husband" }] });
    const h = k.planner.week.households.load().household;
    expect(String(r.message)).toContain(savedRulesText(h, listOptions(k.kit.db), { weekday: "Saturday", meal: null }));
    expect(String(r.message)).not.toContain(REPLY);
    expect(m.purposes()).not.toContain("reply");
    expect(JSON.stringify(h)).toBe(before);
    expect(k.planner.week.households.load().setup.rules?.items.length).toBe(savedRules(h, listOptions(k.kit.db), { weekday: "Saturday", meal: null }).length);
  });

  it("\"remove 1\" takes the option off, worded from what was removed, with no read", async () => {
    const m = rulesModel();
    const k = await afterPart6(m);
    await tellAndUpdate(k, { lines: [{ text: "what have you saved for Saturdays?", who: "Manish", relation: "husband" }] });
    const reads = m.purposes().filter((p) => p === "read").length;
    const r: any = await tellAndUpdate(k, { lines: [{ text: "remove 1", who: "Manish", relation: "husband" }] });
    expect(m.purposes().filter((p) => p === "read").length).toBe(reads);
    expect(listOptions(k.kit.db)).toEqual([]);
    expect(String(r.message)).toBe("Removed Egg Satti Soru from your Saturday lunch options.");
    expect(k.planner.week.households.load().setup.rules ?? null).toBeNull();
  });

  it("\"remove the aloo fry one\" removes that rule by its words; the pairing by its number", async () => {
    const m = rulesModel();
    const k = await afterPart6(m);
    await tellAndUpdate(k, { lines: [{ text: "what have you saved for Saturdays?", who: "Manish", relation: "husband" }] });
    const r: any = await tellAndUpdate(k, { lines: [{ text: "remove the aloo fry one", who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "household").some((n) => n.id === "aloo-fry-is-usually-made-on-saturday-for-lunch")).toBe(false);
    expect(String(r.message)).toBe("Removed: Aloo fry is usually made on Saturday for lunch.");
    // The same words again are a line already read: asked in other words.
    await tellAndUpdate(k, { lines: [{ text: "and what is saved for Saturdays now?", who: "Manish", relation: "husband" }] });
    const n = savedRules(k.planner.week.households.load().household, listOptions(k.kit.db), { weekday: "Saturday", meal: null }).findIndex((x) => x.kind === "need" && x.id === PAIRING.id) + 1;
    await tellAndUpdate(k, { lines: [{ text: `remove ${n}`, who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "household").some((x) => x.id === PAIRING.id)).toBe(false);
  });

  it("words that name more than one are asked again by number; a line that picks none is read as usual", async () => {
    const m = rulesModel([{ ...nothing, plan_question: "what's for dinner" }]);
    const k = await afterPart6(m);
    await tellAndUpdate(k, { lines: [{ text: "what have you saved for Saturdays?", who: "Manish", relation: "husband" }] });
    const r: any = await tellAndUpdate(k, { lines: [{ text: "remove the satti soru one", who: "Manish", relation: "husband" }] });
    expect(String(r.message)).toBe("Which one? Say its number.");
    expect(listOptions(k.kit.db).length).toBe(1);
    expect(k.planner.week.households.load().setup.rules?.items.length).toBeGreaterThan(1);
    const reads = m.purposes().filter((p) => p === "read").length;
    await tellAndUpdate(k, { lines: [{ text: "ok what's for dinner", who: "Manish", relation: "husband" }] });
    expect(m.purposes().filter((p) => p === "read").length).toBe(reads + 1);
    expect(k.planner.week.households.load().setup.rules ?? null).toBeNull();
    expect(listOptions(k.kit.db).length).toBe(1);
  });
});

describe("fix round 1", () => {
  const ADD = "Add this rice for Saturday lunch option";
  const PAIRING = { id: "satti-pairing", text: "When there is Egg Satti Soru, no egg curry or boiled eggs, and steamed rice for Appa", meals: ["Lunch"], days: null,
    hard: false, scope: "plate" as const, when: ["satti soru"], said: { quote: "since the satti soru already has egg in it", by: "Manish", on: "2026-12-08" } };
  async function afterPart6(m: ReturnType<typeof fakeModel>) {
    const k = await familyB(m, tuesday());
    const s = k.planner.week.households.load();
    const tree = s.household.tree.map((n) => ({ ...n, needs: [...n.needs.filter((x) => !/satti soru/i.test(x.text)), ...(n.id === "household" ? [PAIRING] : [])] }));
    k.planner.week.households.save({ ...s, household: { ...s.household, tree } }, "test");
    addOption(k.kit.db, { dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], everyDays: null, said: ADD }, "Manish");
    return k;
  }
  const RULES_READ = { ...nothing, rules_asked: { weekday: "Saturday", meal: null } };
  const listed = async (more: object[] = []) => {
    const m = fakeModel({ read: [RULES_READ, ...more], plan: [planned], revise: [planned], score: [allPass([])], reply: [{ message: "ok", question: "" }] });
    const k = await afterPart6(m);
    await tellAndUpdate(k, { lines: [{ text: "what have you saved for Saturdays?", who: "Manish", relation: "husband" }] });
    return { m, k, items: k.planner.week.households.load().setup.rules!.items };
  };
  const allNeedIds = (k: Awaited<ReturnType<typeof familyB>>) => k.planner.week.households.load().household.tree.flatMap((n) => n.needs.map((x) => x.id)).sort();
  const reads = (m: ReturnType<typeof fakeModel>) => m.purposes().filter((p) => p === "read").length;

  for (const line of ["drop 2 rotis from dinner", "cancel saturday lunch, we're eating out"]) {
    it(`a pending list never takes "${line}": it is read as usual and nothing is removed`, async () => {
      const { m, k } = await listed([nothing]);
      const needs = allNeedIds(k), before = reads(m);
      const r: any = await tellAndUpdate(k, { lines: [{ text: line, who: "Manish", relation: "husband" }] });
      expect(reads(m)).toBe(before + 1);
      expect(allNeedIds(k)).toEqual(needs);
      expect(listOptions(k.kit.db).length).toBe(1);
      expect(String(r.message ?? "")).not.toContain("Which one?");
      expect(k.planner.week.households.load().setup.rules ?? null).toBeNull();
    });
  }

  it("\"remove 2\" and \"the second one\" remove item 2, with no read", async () => {
    for (const line of ["remove 2", "the second one"]) {
      const { m, k, items } = await listed();
      const two = items[1];
      expect(two.kind).toBe("need");
      const before = reads(m);
      const r: any = await tellAndUpdate(k, { lines: [{ text: line, who: "Manish", relation: "husband" }] });
      expect(reads(m)).toBe(before);
      expect(allNeedIds(k)).not.toContain((two as { id: string }).id);
      expect(String(r.message)).toStartWith("Removed: ");
    }
  });

  it("a household pairing's \"no boiled egg for grandpa\" holds on grandpa's plate only; a name nobody has is never enforced", () => {
    const tree: any[] = [
      { id: "household", kind: "household", name: "Household", about: [], said: [], presence: { usuallyHome: true }, needs: [
        { id: "biryani", text: "When there is Egg Biryani, no boiled egg for grandpa", meals: ["Lunch"], days: null, hard: false, scope: "plate", when: ["biryani"], said: { quote: "biryani already has egg, so no boiled egg for grandpa", by: "Meera" } },
        { id: "nani", text: "When there is Egg Biryani, no egg curry for nani", meals: ["Lunch"], days: null, hard: false, scope: "plate", when: ["biryani"], said: { quote: "no egg curry for nani", by: "Meera" } }] },
      { id: "grandpa", kind: "person", name: "Grandpa", parent: "household", about: [], said: [], needs: [], presence: { usuallyHome: true } },
      { id: "son", kind: "person", name: "Kunal", parent: "household", about: [], said: [], needs: [], presence: { usuallyHome: true } },
      { id: "daughter", kind: "person", name: "Tara", parent: "household", about: [], said: [], needs: [], presence: { usuallyHome: true } }];
    const h = { tree, routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] }, weights: fixture().weights, bars: fixture().bars };
    const dishes = ["Egg Biryani", "Boiled egg", "Egg curry"];
    const meal = { date: "2026-12-26", meal: "Lunch", status: "cook" as const, dishes, plates: ["grandpa", "son", "daughter"].map((who) => ({ who, dishes })) };
    const logs: string[] = [];
    const breaks = hardNeedBreaks([meal], h as any, (l) => logs.push(l));
    expect(breaks).toHaveLength(1);
    expect(breaks[0]).toContain("Boiled egg is on Grandpa's plate");
    expect(pairingParts(tree[0].needs[1], tree as any)).toMatchObject([{ who: null, unresolved: "nani" }]);
    expect(logs.some((l) => l.includes('"nani" is no one in the household'))).toBe(true);
  });

  it("the pairing line words a person as whoever said it meant them, not as whoever answered", async () => {
    const pairing = { node: "household", text: "When there is Egg Satti Soru, no egg curry or boiled eggs, and steamed rice for father-in-law", meals: ["Lunch"],
      hard: false, scope: "plate", when: ["satti soru"], said: { quote: "since the satti soru already has egg in it", by: "Manish" } };
    const m = model([readOf("unclear", [pairing]), nothing]);
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    const r: any = await tellAndUpdate(k, { lines: [{ text: "Every time", who: "Lata" }] });
    expect(String(r.message ?? "")).toContain("Saved: whenever Egg Satti Soru is made, no egg curry or boiled eggs, and steamed rice for dad.");
  });

  it("a pairing choice has no weekday of its own, and a read that writes it again saves it once", async () => {
    const pairing = { node: "household", text: PAIRING.text, meals: ["Lunch"], hard: false, scope: "plate", when: ["satti soru"], said: { quote: PAIRING.said.quote, by: "Manish" } };
    const again = { ...pairing, text: "When there is Egg Satti Soru, no egg curry or boiled eggs, steamed rice for Appa", when: ["Egg Satti Soru"] };
    const m = model([readOf("unclear", [pairing]), { ...nothing, needs: { upsert: [again] } }]);
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(k.planner.week.households.load().setup.choice?.dish).toBe("Egg Satti Soru");
    await tellAndUpdate(k, { lines: [{ text: "Every time", who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "household").filter((n) => (n.when ?? []).some((w) => /satti soru/i.test(w))).length).toBe(1);
  });
});

// Task 9, fix round 1: the e2e of 8 Dec, from the family's words.
describe("Task 9 fix round 1: every saved thing is said, the check keeps the read's rules, one person one entry", () => {
  const VOICE = "uh hi, it's Manish, so uh, Yash doesn't like the bottle gourd, and can we do paneer on Friday dinner, ok thanks";
  const GOURD = { node: "son", text: "No bottle gourd for Yash", meals: [], hard: false, scope: "plate", said: { quote: "Yash doesn't like the bottle gourd", by: "Manish" } };
  const PANEER = { node: "household", text: "Paneer for dinner on Fridays", meals: ["Dinner"], days: "Fridays", hard: false, scope: "range", said: { quote: "can we do paneer on Friday dinner", by: "Manish" } };
  const FRIDAY_TOUCH = { date: FRI, meal: "Dinner", want: "paneer for dinner", remove: [] };
  const voiceRead = (keep: string, needs: object[]) => ({ touches: [{ ...FRIDAY_TOUCH, keep }], answered: [], saved: [], needs: { upsert: needs } });
  const fridayNeeds = (k: Awaited<ReturnType<typeof familyB>>) => needsOf(k, "household").filter((n) => /^paneer for dinner on fridays/i.test(n.text));
  const withVerify = (reads: object[], verify: object[]) => fakeModel({ read: reads, verify, plan: [planned], revise: [planned], score: [allPass([])], reply: [{ message: "Saturday lunch: steamed rice for dad.", question: "" }] });

  it("the read's pairing rule never takes a dish wanted now and then on a day (khichdi sometimes on Sundays): that is an option", async () => {
    const { NEED_RULES } = await import("./read");
    const pairing = NEED_RULES.split("  - ").find((b) => b.startsWith("What goes with a dish travels with it"))!;
    expect(pairing).toMatch(/now and then on a day[\s\S]*is an option \(the read's "options"\), never a need/);
  });

  it("the voice note: the bottle gourd is said from what was saved; Friday dinner (not planned) the check saved as every Friday is asked", async () => {
    // The read: a this-time touch on Friday dinner (only Saturday is planned) and the dislike; its check adds "every Friday".
    const m = withVerify([voiceRead("this_time", [GOURD]), nothing], [{ needs: { upsert: [PANEER] } }, {}]);
    const k = await familyB(m, tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: VOICE, who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "son").map((n) => n.text)).toContain("No bottle gourd for Yash");
    expect(fridayNeeds(k)).toEqual([]);
    expect(String(r.message)).toContain("Saved: no bottle gourd for Yash.");
    expect(String(r.message)).not.toContain("Saved: every Friday from now on.");
    expect(r.question).toBe("Just this Friday, or every Friday?");
    expect(r.options).toEqual(["Just this Friday", "Every Friday"]);
    const r2: any = await tellAndUpdate(k, { lines: [{ text: "Every Friday", who: "Manish", relation: "husband" }] });
    expect(fridayNeeds(k).map((n) => [n.text, n.from ?? null])).toEqual([["Paneer for dinner on Fridays", null]]);
    expect(String(r2.message)).toContain("Saved: every Friday from now on.");
  });

  it("the voice note, \"Just this Friday\": kept for that Friday only, and said so", async () => {
    const m = withVerify([voiceRead("this_time", [GOURD, PANEER]), nothing], [{}]);
    const k = await familyB(m, tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: VOICE, who: "Manish", relation: "husband" }] });
    expect(r.question).toBe("Just this Friday, or every Friday?");
    const r2: any = await tellAndUpdate(k, { lines: [{ text: "Just this Friday", who: "Manish", relation: "husband" }] });
    expect(fridayNeeds(k).map((n) => [n.from, n.to])).toEqual([[FRI, FRI]]);
    expect(String(r2.message)).toBe(`Saved for this Friday only. ${PLAN_FITS}`);
  });

  it("a pending Friday choice answered by an unrelated line is this time only, even when the check writes every Friday again", async () => {
    const m = withVerify([voiceRead("this_time", [GOURD, PANEER]), nothing], [{}, { needs: { upsert: [PANEER] } }]);
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: VOICE, who: "Manish", relation: "husband" }] });
    const r2: any = await tellAndUpdate(k, { lines: [{ text: "also four eggs for me at lunch", who: "Manish", relation: "husband" }] });
    expect(fridayNeeds(k).map((n) => [n.from, n.to])).toEqual([[FRI, FRI]]);
    // Settled "this time" by an unrelated line: kept for that Friday, and no line (fix round 2 ruling).
    expect(String(r2.message ?? "")).not.toContain("Saved for this Friday only.");
    expect(String(r2.message ?? "")).not.toContain("Saved: every Friday from now on.");
  });

  it("the voice note read as from now on: both lines, the exact Friday one and the dislike", async () => {
    const m = withVerify([voiceRead("from_now", [GOURD, PANEER])], [{}]);
    const k = await familyB(m, tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: VOICE, who: "Manish", relation: "husband" }] });
    expect(String(r.message)).toContain("Saved: every Friday from now on.");
    expect(String(r.message)).toContain("Saved: no bottle gourd for Yash.");
    expect(r.question ?? null).toBeNull();
  });

  it("an option is only what their words ask as one: the pairing line and the voice note add none, and claim none", async () => {
    const SATTI = { dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], every_days: null };
    for (const [text, quote] of [["since the satti soru already has egg in it, no egg curry or boiled eggs, and steamed rice for dad", "since the satti soru already has egg in it"], [VOICE, "can we do paneer on Friday dinner"]]) {
      const k = await familyB(withVerify([{ ...nothing, options: [{ ...SATTI, quote }] }], [{}]), tuesday());
      const r: any = await tellAndUpdate(k, { lines: [{ text, who: "Manish", relation: "husband" }] });
      expect(listOptions(k.kit.db as any).map((o) => o.name)).toEqual([]);
      expect(String(r.message ?? "")).not.toContain("options.");
    }
    // Asked as one, it is kept.
    const k = await familyB(withVerify([{ ...nothing, options: [{ ...SATTI, quote: "Add this rice for Saturday lunch option" }] }], [{}]), tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: "Add this rice for Saturday lunch option", who: "Manish", relation: "husband" }] });
    expect(String(r.message)).toContain("Added to your Saturday lunch options.");
  });

  it("a removed need is said too, worded from what was saved", async () => {
    const m = withVerify([{ ...nothing, needs: { upsert: [], remove: ["keep-her-meals-healthy"] } }], [{}]);
    const k = await familyB(m, tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: "forget the healthy meals thing for me", who: "Lata" }] });
    expect(String(r.message)).toContain("Removed: Keep her meals healthy.");
  });

  describe("the pairing turn: asked once, \"Every time\" saves it, never both lines", () => {
    const LINE = "since the satti soru already has egg in it, no egg curry or boiled eggs, and steamed rice for dad";
    const PAIR = { node: "household", text: "When there is Egg Satti Soru, no egg curry or boiled eggs, and steamed rice for dad", meals: ["Lunch"],
      hard: false, scope: "plate", when: ["satti soru"], said: { quote: "since the satti soru already has egg in it", by: "Manish" } };
    const pairingsOf = (k: Awaited<ReturnType<typeof familyB>>) => needsOf(k, "household").filter((n) => (n.when ?? []).some((w) => /satti soru/i.test(w)));

    it("the check writes the pairing the read left out (the e2e run): it is asked, not saved, and no line is said", async () => {
      // The read saved something else (so the check ran) and no pairing; the check wrote the pairing.
      const m = withVerify([readOf("this_time", [GOURD]), nothing], [{ needs: { upsert: [PAIR] } }, {}]);
      const k = await familyB(m, tuesday());
      const r: any = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Manish", relation: "husband" }] });
      expect(pairingsOf(k)).toEqual([]);
      expect(r.question).toBe("Just this Saturday, or every time Egg Satti Soru is made?");
      expect(String(r.message ?? "")).not.toContain("Saved: whenever");
      expect(String(r.message ?? "")).not.toContain("Changed this Saturday only.");
      const r2: any = await tellAndUpdate(k, { lines: [{ text: "Every time", who: "Manish", relation: "husband" }] });
      expect(pairingsOf(k)).toHaveLength(1);
      expect(String(r2.message)).toContain("Saved: whenever Egg Satti Soru is made, no egg curry or boiled eggs, and steamed rice for dad.");
      expect(String(r2.message)).not.toContain("Changed this Saturday only.");
    });

    it("\"Just this Saturday\" saves nothing standing and says no whenever line", async () => {
      const m = withVerify([readOf("this_time", [PAIR]), nothing], [{}]);
      const k = await familyB(m, tuesday());
      await tellAndUpdate(k, { lines: [{ text: LINE, who: "Manish", relation: "husband" }] });
      const r2: any = await tellAndUpdate(k, { lines: [{ text: "Just this Saturday", who: "Manish", relation: "husband" }] });
      expect(pairingsOf(k)).toEqual([]);
      expect(String(r2.message ?? "")).not.toContain("Saved: whenever");
    });

    it("a pairing saved at once (said for every time) never comes with \"Changed this Saturday only.\"", async () => {
      // A this-time touch for the rice, and the pending choice answered "Every time" in the same message.
      const m = withVerify([readOf("this_time", [PAIR]), readOf("this_time")], [{}]);
      const k = await familyB(m, tuesday());
      await tellAndUpdate(k, { lines: [{ text: LINE, who: "Manish", relation: "husband" }] });
      const r2: any = await tellAndUpdate(k, { lines: [{ text: "Every time, and steamed rice for dad this saturday", who: "Manish", relation: "husband" }] });
      expect(pairingsOf(k)).toHaveLength(1);
      expect(String(r2.message)).toContain("Saved: whenever Egg Satti Soru is made");
      expect(String(r2.message)).not.toContain("Changed this Saturday only.");
    });
  });

  it("\"my dad has lunch at home\" on the old tree (father \"my dad\" and father-in-law): one home lunch, where his is saved", async () => {
    const WHERE = (who: string) => ({ who, meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "home" });
    // The read writes it on father, its check again on father-in-law (the e2e failure: a second lunch-at-home rule for dad).
    const m = withVerify([{ ...nothing, routine: { where: { upsert: [WHERE("father")] } } }], [{ routine: { where: { upsert: [WHERE("father-in-law")] } } }]);
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: "my dad has lunch at home", who: "Manish", relation: "husband" }] });
    const home = k.planner.week.households.load().household.routine.where.filter((w) => ["father", "father-in-law"].includes(w.who) && /lunch/i.test(w.meal) && w.where === "home");
    // The fixture already holds father's Mon-Fri home lunch ("father-lunch").
    expect(home.map((w) => w.id)).toEqual(["father-lunch"]);
  });

  it("the same, both written by the read: one entry; and \"my dad and my father-in-law\" are two people, left as said", async () => {
    const WHERE = (who: string) => ({ who, meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "home" });
    const both = { ...nothing, routine: { where: { upsert: [WHERE("father"), WHERE("father-in-law")] } } };
    const k = await familyB(withVerify([both], [{}]), tuesday());
    await tellAndUpdate(k, { lines: [{ text: "my dad has lunch at home", who: "Manish", relation: "husband" }] });
    const homeOf = (kk: typeof k) => kk.planner.week.households.load().household.routine.where.filter((w) => ["father", "father-in-law"].includes(w.who) && /lunch/i.test(w.meal)).map((w) => w.who);
    expect(homeOf(k)).toEqual(["father"]);
    const k2 = await familyB(withVerify([both], [{}]), tuesday());
    await k2.op("tell", { lines: [{ text: "my dad and my father-in-law have lunch at home", who: "Manish", relation: "husband" }] });
    expect(homeOf(k2).sort()).toEqual(["father", "father-in-law"]);
  });
});

// Task 9, fix round 2 (re-review): from the family's words.
describe("Task 9 fix round 2", () => {
  const VOICE = "uh hi, it's Manish, so uh, Yash doesn't like the bottle gourd, and can we do paneer on Friday dinner, ok thanks";
  const PANEER = { node: "household", text: "Paneer for dinner on Fridays", meals: ["Dinner"], days: "Fridays", hard: false, scope: "range", said: { quote: "can we do paneer on Friday dinner", by: "Manish" } };
  const FRIDAY_TOUCH = { date: FRI, meal: "Dinner", want: "paneer for dinner", remove: [] };
  const withVerify = (reads: object[], verify: object[]) => fakeModel({ read: reads, verify, plan: [planned], revise: [planned], score: [allPass([])], reply: [{ message: "Saturday lunch: steamed rice for dad.", question: "" }] });
  const fridayNeeds = (k: Awaited<ReturnType<typeof familyB>>) => needsOf(k, "household").filter((n) => /^paneer for dinner on fridays/i.test(n.text));

  it("an option the read wrongly lists for the voice note's dish never takes the family's need with it", async () => {
    const wrong = { dish: "Paneer", meal: "Dinner", weekdays: ["Fri"], every_days: null, quote: "can we do paneer on Friday dinner" };
    const m = withVerify([{ touches: [{ ...FRIDAY_TOUCH, keep: "from_now" }], answered: [], saved: [], options: [wrong], needs: { upsert: [PANEER] } }], [{ needs: { upsert: [PANEER] } }]);
    const k = await familyB(m, tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: VOICE, who: "Manish", relation: "husband" }] });
    expect(fridayNeeds(k)).toHaveLength(1);
    expect(String(r.message)).toContain("Saved: every Friday from now on.");
    expect(String(r.message)).not.toContain("options.");
  });

  it("the check sending back an old need as it is (legacy shape) is no Saved line", async () => {
    // A legacy need as stored before need() shaped it: no scope, no from/to, an empty when.
    const legacy = { id: "old-rasam", text: "Rasam on Wednesdays for lunch", meals: ["Lunch"], days: "Wednesdays", hard: false, when: [], said: { quote: "rasam on wednesdays", by: "Lata" } };
    const resent = { node: "household", id: "old-rasam", text: "Rasam on Wednesdays for lunch", meals: ["Lunch"], days: "Wednesdays", hard: false, scope: "plate", said: { quote: "rasam on wednesdays", by: "Lata" } };
    const gourd = { node: "son", text: "No bottle gourd for Yash", meals: [], hard: false, scope: "plate", said: { quote: "Yash doesn't like the bottle gourd", by: "Manish" } };
    // Sent back as it is by the read and by its check alike.
    const m = withVerify([{ ...nothing, needs: { upsert: [gourd, resent] } }], [{ needs: { upsert: [resent] } }]);
    const k = await familyB(m, tuesday());
    const h = k.planner.week.households.load();
    k.planner.week.households.save({ ...h, household: { ...h.household, tree: h.household.tree.map((n) => (n.id === "household" ? { ...n, needs: [...n.needs, legacy as any] } : n)) } }, "fixture");
    const r: any = await tellAndUpdate(k, { lines: [{ text: VOICE, who: "Manish", relation: "husband" }] });
    expect(String(r.message)).toContain("Saved: no bottle gourd for Yash.");
    expect(String(r.message)).not.toMatch(/rasam|Wednesday/i);
  });

  it("a Friday choice settled by an unrelated line keeps it that Friday and says nothing; \"Just this Friday\" says it", async () => {
    const read = { touches: [{ ...FRIDAY_TOUCH, keep: "this_time" }], answered: [], saved: [], needs: { upsert: [PANEER] } };
    const k = await familyB(withVerify([read, nothing], [{}]), tuesday());
    await tellAndUpdate(k, { lines: [{ text: VOICE, who: "Manish", relation: "husband" }] });
    const r2: any = await tellAndUpdate(k, { lines: [{ text: "what time is the cook coming", who: "Manish", relation: "husband" }] });
    expect(fridayNeeds(k).map((n) => [n.from, n.to])).toEqual([[FRI, FRI]]);
    expect(String(r2.message ?? "")).not.toContain("Saved for this Friday only.");
    const k2 = await familyB(withVerify([read, nothing], [{}]), tuesday());
    await k2.op("tell", { lines: [{ text: VOICE, who: "Manish", relation: "husband" }] });
    const r3: any = await k2.op("tell", { lines: [{ text: "Just this Friday", who: "Manish", relation: "husband" }] });
    expect(String(r3.message)).toBe(`Saved for this Friday only. ${PLAN_FITS}`);
  });

  it("\"Add this rice for Saturday lunch option\" is the option line only: no meal changes, no Changed line", async () => {
    const ADD = "Add this rice for Saturday lunch option";
    const read = { touches: [{ date: SAT, meal: "Lunch", want: "add Egg Satti Soru", remove: [], keep: "this_time" }],
      answered: [], saved: [], options: [{ dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], every_days: null, quote: ADD }] };
    const m = withVerify([read], [{}]);
    const k = await familyB(m, tuesday());
    const before = JSON.stringify(k.planner.week.plans.list(SAT, SAT));
    const r: any = await tellAndUpdate(k, { lines: [{ text: ADD, who: "Manish", relation: "husband" }] });
    expect(r.message).toBe("Added to your Saturday lunch options.");
    expect(m.purposes()).not.toContain("plan");
    expect(JSON.stringify(k.planner.week.plans.list(SAT, SAT))).toBe(before);
  });

  // Fix round 3 (re-review): only the option's own meal is left alone; the rest of the line still counts.
  it("\"Add this rice as a Saturday lunch option, and no paneer tonight\": the option is saved and tonight changes", async () => {
    const MIXED = "Add this rice as a Saturday lunch option, and no paneer tonight";
    const TUE = "2026-12-08";
    const read = { touches: [{ date: SAT, meal: "Lunch", want: "add Egg Satti Soru", remove: [], keep: "this_time" },
      { date: TUE, meal: "Dinner", want: "no paneer", remove: ["Paneer butter masala"], keep: "this_time" }],
      answered: [], saved: [], options: [{ dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], every_days: null, quote: MIXED }] };
    const m = withVerify([read], [{}]);
    const k = await familyB(m, tuesday());
    const tueDinner = { date: TUE, meal: "Dinner", status: "cook", dishes: ["Phulka", "Paneer butter masala"], plates: [], cook: "the cook", note: null };
    k.planner.week.plans.save([...fixture().plans, tueDinner] as any, "fixture");
    const satLunch = JSON.stringify(k.planner.week.plans.list(SAT, SAT).find((x: any) => x.meal === "Lunch")?.dishes);
    const r: any = await tellAndUpdate(k, { lines: [{ text: MIXED, who: "Manish", relation: "husband" }] });
    expect(String(r.message)).toContain("Added to your Saturday lunch options.");
    // tell's own words say it is saved (owner, 10 Dec); update_plan's message, joined before them, shows what tonight became.
    expect(String(r.message)).toContain("Saved for this Tuesday only.");
    const tue = k.planner.week.plans.list(TUE, TUE).find((x: any) => x.meal === "Dinner");
    expect(tue?.dishes).not.toContain("Paneer butter masala");
    expect(JSON.stringify(k.planner.week.plans.list(SAT, SAT).find((x: any) => x.meal === "Lunch")?.dishes)).toBe(satLunch);
    expect(String(r.message)).not.toContain("Changed this Saturday only.");
  });

  it("a new need is said even when its quote is their words paraphrased", async () => {
    const LINE = "Yash won't touch mushrooms anymore";
    const needAsRead = { node: "son", text: "No mushrooms for Yash", meals: [], hard: false, scope: "plate", said: { quote: "he hates mushrooms", by: "Manish" } };
    const k = await familyB(withVerify([{ ...nothing, needs: { upsert: [needAsRead] } }], [{}]), tuesday());
    const r: any = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Manish", relation: "husband" }] });
    expect(needsOf(k, "son").some((n) => /mushroom/i.test(n.text))).toBe(true);
    expect(String(r.message)).toContain("Saved: no mushrooms for Yash.");
  });

  // Fix round 4, e2e turn 2: "Aarav doesn't like the bottle gourd" was read as a pairing on bottle gourd and said as "Saved:
  // whenever Bottle Gourd is made, no bottle gourd for Aarav."
  it("a pairing on the very dish it keeps off is saved and said as a plain dislike", async () => {
    const LINE = "Aarav doesn't like the bottle gourd";
    const asRead = { node: "son", text: "When Bottle Gourd is made, no bottle gourd for Aarav", when: ["Bottle Gourd"], meals: [], hard: false, scope: "plate", said: { quote: LINE, by: "Manish" } };
    const k = await familyB(withVerify([{ ...nothing, needs: { upsert: [asRead] } }], [{}]), tuesday());
    const s = k.planner.week.households.load();
    const tree = s.household.tree.map((n: any) => (n.id === "son" ? { ...n, name: "Aarav" } : n));
    k.planner.week.households.save({ ...s, household: { ...s.household, tree } }, "test");
    const r: any = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Manish", relation: "husband" }] });
    const saved = needsOf(k, "son").find((n) => /bottle gourd/i.test(n.text));
    expect(saved?.text).toBe("No bottle gourd for Aarav");
    expect(saved?.when ?? []).toEqual([]);
    expect(String(r.message)).toContain("Saved: no bottle gourd for Aarav.");
    expect(String(r.message)).not.toContain("whenever");
  });

  // Fix round 3, e2e turn 4: a hard-need break found on dad's plate was revised as the whole meal, and the family's Egg Satti Soru
  // became Vegetable Satti Soru for everyone (with a paratha for Aarav nobody asked for).
  it("a break on dad's plate revises only dad's plate: the others keep Egg Satti Soru", async () => {
    const PAIRING = "since the satti soru already has egg in it, no egg curry or boiled eggs, and steamed rice for dad";
    const ONE = ["Egg Satti Soru", "Moong dal", "Aloo fry"];
    const plates = (dad: string[], rest: string[], aarav: string[] = rest) => (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [], plates: [
      { who: "self", dishes: rest }, { who: "son", dishes: aarav }, { who: "husband", dishes: rest }, { who: "father-in-law", dishes: rest }, { who: "father", dishes: dad }] })) });
    const m = fakeModel({
      read: [{ touches: [{ date: SAT, meal: "Lunch", want: "no egg curry or boiled eggs; steamed rice for father", remove: ["Egg curry", "Two boiled eggs", "One boiled egg", "Four boiled eggs"], keep: "this_time" }], answered: [], saved: [] }],
      verify: [{}],
      // The plan step leaves Egg Satti Soru on dad's plate beside his rice (a hard break); the revise swaps the whole table.
      plan: [plates([...ONE, "Steamed rice"], ONE)],
      revise: [plates(["Vegetable Satti Soru", "Steamed rice", "Moong dal", "Aloo fry"], ["Vegetable Satti Soru", "Moong dal", "Aloo fry"], ["Vegetable Satti Soru", "Plain paratha"])],
      score: [allPass([])], reply: [{ message: "Saturday lunch: steamed rice for dad.", question: "" }] });
    const k = await familyB(m, tuesday());
    await tellAndUpdate(k, { lines: [{ text: PAIRING, who: "Manish", relation: "husband" }] });
    expect(m.purposes()).toContain("revise");
    const lunch = k.planner.week.plans.list(SAT, SAT).find((x: any) => x.meal === "Lunch")!;
    const plate = (who: string) => lunch.plates.find((p: any) => p.who === who)?.dishes ?? [];
    for (const who of ["self", "son", "husband", "father-in-law"]) expect(plate(who)).toContain("Egg Satti Soru");
    expect(plate("son")).not.toContain("Plain paratha");
    expect(plate("father")).toEqual(expect.arrayContaining(["Vegetable Satti Soru", "Steamed rice"]));
    expect(plate("father")).not.toContain("Egg Satti Soru");
  });

  // Fix round 4: the plate guard froze every plate but the code-broken one, so a hard failure only the scorer sees (Yash's
  // cashew allergy) stayed on his plate.
  it("a scorer-found hard failure on Yash's plate beside dad's break: both plates may change, the others are kept", async () => {
    const PAIRING = "since the satti soru already has egg in it, no egg curry or boiled eggs, and steamed rice for dad";
    const ONE = ["Egg Satti Soru", "Moong dal", "Aloo fry"];
    const plates = (dad: string[], rest: string[], son: string[] = rest) => (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [], plates: [
      { who: "self", dishes: rest }, { who: "son", dishes: son }, { who: "husband", dishes: rest }, { who: "father-in-law", dishes: rest }, { who: "father", dishes: dad }] })) });
    const LUNCH = `${SAT} Lunch`;
    const cashewFails = { ...allPass([]), needs: [{ id: "cashew-allergy", met: false, why: "The kheer on Yash's plate has cashews", meals: [LUNCH] }] };
    const m = fakeModel({
      read: [{ touches: [{ date: SAT, meal: "Lunch", want: "no egg curry or boiled eggs; steamed rice for father", remove: ["Egg curry", "Two boiled eggs", "One boiled egg", "Four boiled eggs"], keep: "this_time" }], answered: [], saved: [] }],
      verify: [{}],
      plan: [plates([...ONE, "Steamed rice"], ONE)],
      revise: [plates(["Vegetable Satti Soru", "Steamed rice", "Moong dal", "Aloo fry"], ["Vegetable Satti Soru", "Moong dal", "Aloo fry"], ["Egg Satti Soru", "Moong dal", "Plain paratha"])],
      score: [cashewFails, allPass([])], reply: [{ message: "Saturday lunch: steamed rice for dad.", question: "" }] });
    const k = await familyB(m, tuesday());
    const f = fixture();
    const tree = f.tree.map((n: any) => (n.id === "son" ? { ...n, needs: [...n.needs, { id: "cashew-allergy", text: "Cashew allergy", meals: [], hard: true, scope: "plate" }] } : n));
    k.planner.week.households.save({ household: { tree, routine: f.routine, weights: f.weights, bars: f.bars }, setup: f.setup }, "fixture");
    await tellAndUpdate(k, { lines: [{ text: PAIRING, who: "Manish", relation: "husband" }] });
    expect(m.purposes()).toContain("revise");
    const lunch = k.planner.week.plans.list(SAT, SAT).find((x: any) => x.meal === "Lunch")!;
    const plate = (who: string) => lunch.plates.find((p: any) => p.who === who)?.dishes ?? [];
    expect(plate("son")).not.toContain("Kheer");
    expect(plate("son")).toContain("Plain paratha");
    expect(plate("father")).toEqual(expect.arrayContaining(["Vegetable Satti Soru", "Steamed rice"]));
    for (const who of ["self", "husband", "father-in-law"]) {
      expect(plate(who)).toContain("Egg Satti Soru");
      expect(plate(who)).not.toContain("Vegetable Satti Soru");
    }
  });
});

describe("said back from what was stored", () => {
  const tree: any[] = [
    { id: "household", kind: "household", name: "Home", parent: null, about: [], needs: [] },
    { id: "child", kind: "person", name: "the child", parent: "household", about: [], needs: [] },
    { id: "grandpa", kind: "person", name: "Grandpa", parent: "household", about: [], needs: [] },
  ];
  const said = { quote: "q", by: null, on: "" };
  const need = (id: string, o: object) => ({ id, text: "words", meals: [], hard: true, said, ...o });
  it("a shaped need is said from its shape", () => {
    const n = need("n1", { node: "child", meals: ["Lunch"], shape: { include: [{ dish: "plain paratha" }], count: 2 } });
    expect(savedLine(n as any, tree)).toBe("Saved: the child's Lunch, 2 plain parathas.");
  });
  it("a when shape is said from its shape", () => {
    const n = need("n2", { node: "child", meals: ["Breakfast"], when: ["upma"], shape: { when: { has: [{ dish: "upma" }], then: [{ dish: "pancake" }], not: [{ dish: "upma" }] } } });
    expect(pairingLine(n as any, "Upma", tree, "")).toBe("Saved: when Breakfast is upma, pancake and no upma for the child.");
  });
  it("a need without a shape is said as today", () => {
    expect(savedLine({ text: "Aarav doesn't like the bottle gourd", node: "household" }, tree)).toBe("Saved: aarav doesn't like the bottle gourd.");
  });
  it("more than 3 saved lines are grouped by person under one Saved:", () => {
    const l = (who: string, t: string) => ({ who, line: `Saved: ${t}.` });
    expect(groupSaved([l("child", "a"), l("child", "b"), l("grandpa", "c")], tree)).toHaveLength(3);
    expect(groupSaved([l("child", "a"), l("grandpa", "c"), l("child", "b"), l("grandpa", "d")], tree)).toEqual(["Saved:", "the child: a; b.", "Grandpa: c; d."]);
  });
  it("recap lists slots and firm rules, no soft ones, ends with the one line", () => {
    const t: any[] = JSON.parse(JSON.stringify(tree));
    t[1].needs = [
      need("a", { meals: ["Lunch"], shape: { include: [{ dish: "plain paratha" }], count: 2 } }),
      need("b", { text: "likes mango lassi", hard: false }),
    ];
    t[2].needs = [need("c", { shape: { exclude: [{ group: "egg" }] } })];
    const routine = { where: [], cooks: [], words: [], meals: [
      { name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" },
      { name: "Tiffin", for: ["child"], weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], fill: { from: { meal: "Breakfast" } } },
      { name: "School lunch", planned: false },
    ] };
    const text = recapText({ tree: t, routine, weights: {}, bars: {} } as any);
    const lines = text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(lines.at(-1)).toBe("Tell me if anything's wrong.");
    expect(text).not.toContain("mango");
    expect(text).not.toContain("rules");
    expect(text).toContain("Tiffin on Mon-Fri for the child, the breakfast.");
    expect(text).toContain("School lunch is not planned, it isn't made at home.");
    expect(text).toContain("the child: Lunch 2 plain parathas.");
    expect(text).toContain("Grandpa: never egg.");
  });
  it("a slot line fires only for a new or changed fill or planned:false, whatever the key order", () => {
    const fill = { from: { meal: "Breakfast", when: [{ kind: "Idli" }] }, own: [{ dish: "pancake" }] };
    const reordered = { own: [{ dish: "pancake" }], from: { when: [{ kind: "Idli" }], meal: "Breakfast" } };
    const before = [{ name: "Lunch" }, { name: "Tiffin", fill, time: "8" }] as any[];
    expect(changedSlotLines(before, [{ name: "Lunch" }, { name: "Tiffin", fill: reordered, time: "9" }] as any[], tree)).toEqual([]);
    expect(changedSlotLines(before, [{ name: "Lunch", fill: { always: [{ dish: "fruit" }] } }, before[1]] as any[], tree)).toEqual(["Saved: Lunch, always fruit."]);
    expect(changedSlotLines(before, [...before, { name: "School lunch", planned: false }] as any[], tree)).toEqual(["Saved: School lunch is not planned, it isn't made at home."]);
  });
  it("the first plan is the plan only, closed by one short ask; never again once the first plan is set", () => {
    expect(firstPlanMessage("PLAN", true, false)).toBe(`PLAN\n\n${FIRST_PLAN_CLOSE}`);
    expect(firstPlanMessage("PLAN\n\n[Week page](http://x/w/1)", true, false)).toBe(`PLAN\n\n${FIRST_PLAN_CLOSE}\n\n[Week page](http://x/w/1)`);
    expect(FIRST_PLAN_CLOSE).toContain("rest of the week");
    expect(firstPlanMessage("PLAN", true, true)).toBe("PLAN");
    expect(firstPlanMessage("PLAN", false, false)).toBe("PLAN");
  });
});
