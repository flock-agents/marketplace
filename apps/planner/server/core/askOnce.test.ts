// Ask once (docs/2026-12-02-v5-live-run-fixes.md §7): the reply's question is stored, and the next reply sees every question asked.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel, tellAndUpdate } from "./fakeModel.fixture";
import { REPLY_SYSTEM } from "./reply";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const dinner = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", "Aloo methi"], plates: [{ who: "household", dishes: ["Phulka", "Aloo methi"] }] });
const light = (dish: string): PlannedMeal => ({ ...dinner("2026-12-05"), dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
const DATES = ["2026-12-04", "2026-12-05", "2026-12-06"];
const touch = (want: string) => ({ touches: [{ date: "2026-12-05", meal: "Dinner", want }], answered: [], saved: [], plan_ok: false });
const Q = "When the cook has one hour, should the light dish come first?";

describe("ask once", () => {
  it("reply question is stored and shown next time", async () => {
    const model = fakeModel({ read: [touch("something lighter"), touch("lighter still")], plan: [{ meals: [light("Moong dal khichdi")] }, { meals: [light("Vegetable soup")] }],
      score: [allPass(DATES.map(dinner))], reply: [{ message: "Done.", question: Q }, { message: "Done again.", question: "" }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    // The first plan is settled: while it is still open, a change shows it again closed by its one line and asks nothing (cycle.ts firstOpen).
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: DATES[0], to: DATES[2] }, settledAt: "2026-12-01T10:00:00.000Z" } }, "test");
    k.planner.week.plans.save(DATES.map(dinner), "app");
    await tellAndUpdate(k, { lines: [{ text: "make Saturday dinner lighter", who: "Shiva" }] });
    const qs = k.planner.week.households.load().setup.questions;
    expect(qs[qs.length - 1]!.text).toBe(Q);
    await tellAndUpdate(k, { lines: [{ text: "even lighter please", who: "Shiva" }] });
    const replies = model.calls.filter((c) => c.purpose === "reply");
    expect(replies[0]!.user).not.toContain(Q);
    expect(replies[1]!.user).toContain("Questions already asked");
    expect(replies[1]!.user.split("Questions already asked")[1]).toContain(Q);
    expect(k.planner.week.households.load().setup.questions.filter((x) => x.text === Q)).toHaveLength(1);
  });

  it("the reply system never asks again about asked, answered or accepted-for-now things", () => {
    expect(REPLY_SYSTEM).toContain("Questions already asked");
    expect(REPLY_SYSTEM).toMatch(/never ask again/i);
    expect(REPLY_SYSTEM).toMatch(/accepted for now/i);
  });

  async function settled(model: ReturnType<typeof fakeModel>) {
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: DATES[0], to: DATES[2] } } }, "test");
    k.planner.week.plans.save(DATES.map(dinner), "app");
    return k;
  }

  it("a multi-step turn stores only the question that is sent", async () => {
    const rest = ["2026-12-07", "2026-12-08"].map(dinner);
    const model = fakeModel({ read: [{ ...touch("something lighter"), plan_range: { from: "2026-12-07", to: "2026-12-08" } }], plan: [{ meals: [light("Moong dal khichdi")] }, { meals: rest }],
      score: [allPass(DATES.map(dinner)), allPass(rest)], reply: [{ message: "Lighter.", question: "First question?" }, { message: "Rest planned.", question: "Second question?" }] });
    const k = await settled(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "good, make Saturday lighter", who: "Shiva" }] });
    const texts = k.planner.week.households.load().setup.questions.map((q) => q.text);
    expect(model.calls.filter((c) => c.purpose === "reply").length).toBeGreaterThan(1);
    // After the first plan (owner 19 Dec) the question goes as `confirm`, never inside a message.
    expect(r.confirm).toEqual(["Second question?"]);
    expect(texts).toContain("Second question?");
    expect(texts).not.toContain("First question?");
  });

  it("questions are capped at 20 and the answer line shows", async () => {
    const model = fakeModel({ read: [touch("lighter"), touch("lighter still")], plan: [{ meals: [light("Moong dal khichdi")] }, { meals: [light("Vegetable soup")] }],
      score: [allPass(DATES.map(dinner))], reply: [{ message: "Done.", question: "" }] });
    const k = await settled(model);
    const st = k.planner.week.households.load();
    const old = Array.from({ length: 25 }, (_, n) => ({ text: `Old question ${n}?`, at: "2026-11-01T00:00:00.000Z" }));
    k.planner.week.households.save({ ...st, setup: { ...st.setup, questions: old } }, "test");
    await tellAndUpdate(k, { lines: [{ text: "make Saturday lighter", who: "Shiva" }] });
    await tellAndUpdate(k, { lines: [{ text: "even lighter please", who: "Shiva" }] });
    const user = model.calls.filter((c) => c.purpose === "reply")[1]!.user;
    const block = user.split("Questions already asked:")[1]!.split("Their saved needs:")[0]!;
    expect(block).not.toContain("Old question 0?");
    expect(block).toContain("Old question 24?");
    expect((block.match(/Old question/g) ?? []).length).toBeLessThanOrEqual(20);
    expect(block).toContain("the family then said");
    expect(k.planner.week.households.load().setup.questions.length).toBeLessThanOrEqual(20);
  });

  it("this turn's read question is not listed as already asked", async () => {
    const model = fakeModel({ read: [{ ...touch("lighter"), question: "Read asks this?" }], plan: [{ meals: [light("Moong dal khichdi")] }],
      score: [allPass(DATES.map(dinner))], reply: [{ message: "Done.", question: "" }] });
    const k = await settled(model);
    await tellAndUpdate(k, { lines: [{ text: "make Saturday lighter", who: "Shiva" }] });
    const user = model.calls.find((c) => c.purpose === "reply")!.user;
    expect(user.split("Questions already asked:")[1]!.split("Their saved needs:")[0]).not.toContain("Read asks this?");
    expect(user).toContain("Read asks this?");
  });

  it("a read question that a later step supersedes is not stored", async () => {
    const rest = ["2026-12-07", "2026-12-08"].map(dinner);
    const model = fakeModel({ read: [{ ...touch("something lighter"), plan_range: { from: "2026-12-07", to: "2026-12-08" }, question: "Read asks this?" }], plan: [{ meals: [light("Moong dal khichdi")] }, { meals: rest }],
      score: [allPass(DATES.map(dinner)), allPass(rest)], reply: [{ message: "Lighter.", question: "" }, { message: "Rest planned.", question: "Sent question?" }] });
    const k = await settled(model);
    await tellAndUpdate(k, { lines: [{ text: "good, make Saturday lighter", who: "Shiva" }] });
    const texts = k.planner.week.households.load().setup.questions.map((q) => q.text);
    expect(texts).toContain("Sent question?");
    expect(texts).not.toContain("Read asks this?");
  });

  it("the family's line shows only when it was read at the closing time", async () => {
    const model = fakeModel({ read: [touch("lighter")], plan: [{ meals: [light("Moong dal khichdi")] }, { meals: [light("Vegetable soup")] }],
      score: [allPass(DATES.map(dinner))], reply: [{ message: "Done.", question: "" }] });
    const k = await settled(model);
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup,
      questions: [{ text: "Old matched?", at: "2026-11-01T00:00:00.000Z", closed: "2026-11-02T00:00:00.000Z" }, { text: "Old trimmed?", at: "2026-11-01T00:00:00.000Z", closed: "2026-11-03T00:00:00.000Z" }],
      chat: [{ who: "Shiva", text: "matched answer", at: "2026-11-02T00:00:00.000Z" }, { who: "Shiva", text: "much later line", at: "2026-11-09T00:00:00.000Z" }] } }, "test");
    await tellAndUpdate(k, { lines: [{ text: "make Saturday lighter", who: "Shiva" }] });
    const user = model.calls.find((c) => c.purpose === "reply")!.user;
    expect(user).toContain("Old matched? (closed; the family then said: Shiva: matched answer)");
    expect(user).toContain("Old trimmed? (closed)");
    expect(user.split("Questions already asked:")[1]!.split("Their saved needs:")[0]).not.toContain("much later line");
  });
});
