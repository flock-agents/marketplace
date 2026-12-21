// "Anything special?" (allergies) still open though the plan was made (22 Dec release; two homes said to go ahead and were never
// asked): it is put to them after it, by the next focus or once by a morning message, under the same rules. No data is changed:
// it is worked out from what 5.6.2 stored.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { emptySetup } from "./householdStore";
import { fakeModel } from "./fakeModel.fixture";
import { GROCERY_ASK } from "./grocery";
import { LATE_SPECIAL, PAUSED } from "../setupFocus";
import type { PlannedMeal } from "./types";

const ASK = "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?";
const NOW = new Date("2026-12-22T09:00:00");
const MEAL_IDS = ["familyBreakfast", "familyLunch", "familyDinner"];
const read = (more: object = {}) => ({ touches: [], answered: [], saved: [], plan_ok: false, answers_ask: true, ...more });
const dinner = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Dal"], plates: [{ who: "household", dishes: ["Dal"] }] });

/** As 5.6.2 stored them two weeks ago. */
const WENT = "2026-12-08T10:00:00.000Z";
const handed = { handedOut: ["special"], handedAt: { special: WENT }, handedAsk: { special: ASK } };
const planned = { ...handed, answered: MEAL_IDS, firstPlan: { from: "2026-12-08", to: "2026-12-10", sent: "2026-12-08", sentAt: WENT }, doneAt: WENT, toldAt: WENT, settledAt: WENT, feedbackAt: WENT };
const paused = { answered: MEAL_IDS, handedOut: [], handedAt: {}, handedAsk: {}, asks: { special: { n: 0, since: WENT } }, offer: null, paused: true };

async function home(setup: object, reads: unknown[] = [read()]) {
  let clock = NOW.getTime();
  const model = fakeModel({ read: reads });
  const k = await boot({ model, now: () => new Date(clock) });
  const { households, plans } = k.planner.week;
  households.save({ ...households.load(), setup: { ...emptySetup(), ...setup } }, "test");
  k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
  plans.save(["2026-12-08", "2026-12-23"].map(dinner), "app");
  const line = (who: string, text: string) => ({ id: `${(clock += 1_000)}-x`, who, text });
  const setupOf = () => households.load().setup;
  return { ...k, model, setupOf, on: (date: string) => { clock = new Date(`${date}T09:00:00`).getTime(); },
    tell: (b: string | null, a: string) => k.op("tell", { lines: [...(b ? [line("Butler", b)] : []), line("Asha", a)] }),
    morning: (date: string): Promise<{ messages: string[] }> => k.op("get_reminder", { which: "morning", date }),
    closed: () => [...setupOf().answered, ...setupOf().skipped].includes("special") };
}

describe("a home whose first plan was made with it open", () => {
  it("the next answer hands it out, setup still done; a no to it closes it and it is gone", async () => {
    const k = await home(planned, [read({ answers_ask: false }), read()]);
    const r = await k.tell(null, "we had dal today");
    expect(r.done).toBe(true);
    expect(r.focus).toContain(LATE_SPECIAL);
    expect(r.focus).toContain(ASK);
    const after = await k.tell(ASK, "no");
    expect(k.setupOf().answered).toContain("special");
    expect(after.focus).not.toContain(ASK);
  });

  it("asked and ignored twice: closed; replies to anything else never count", async () => {
    const k = await home(planned, [read({ answers_ask: false })]);
    await k.tell(null, "hello");
    await k.tell("Hi Asha!", "how are you");
    expect(k.setupOf().asks?.special?.n).toBe(0);
    await k.tell(ASK, "what about a cake?");
    expect((await k.op("status", {})).focus).toContain(ASK);
    const r = await k.tell(ASK, "and candles?");
    expect(k.closed()).toBe(true);
    expect(r.focus).not.toContain(ASK);
  });

  it("the morning message asks it once, last and alone; looked at without a date it is not used up; a later morning has none", async () => {
    const k = await home(planned);
    expect((await k.op("get_reminder", { which: "morning" })).messages.join("\n")).not.toContain(ASK);
    const first = await k.morning("2026-12-23");
    expect(first.messages.at(-1)).toBe(ASK);
    expect(first.messages.join("\n")).not.toContain(GROCERY_ASK);
    expect((await k.morning("2026-12-23")).messages.at(-1)).toBe(ASK);
    expect(k.setupOf().asks?.special?.n).toBe(1);
    k.on("2026-12-23");
    expect((await k.morning("2026-12-24")).messages.join("\n")).not.toContain(ASK);
  });

  it("a bare no to the morning's question closes it, though only their line is passed on", async () => {
    const k = await home(planned);
    await k.morning("2026-12-23");
    await k.tell(null, "no");
    expect(k.setupOf().answered).toContain("special");
    const prompt = (k.model.calls.at(-1) as ModelRequest).user;
    expect(prompt).toContain(ASK);
  });

  it("the morning's question left, then asked once more in the chat and left: that was the second, and the last", async () => {
    const k = await home(planned, [read({ answers_ask: false })]);
    await k.morning("2026-12-23");
    const r = await k.tell(null, "what about a cake?");
    expect(k.closed()).toBe(false);
    expect(r.focus).toContain(ASK);
    await k.tell(ASK, "and candles?");
    expect(k.closed()).toBe(true);
  });

  it("asked once in the chat before: the morning's is the second, and their next line ends it", async () => {
    const k = await home({ ...planned, asks: { special: { n: 1 } } }, [read({ answers_ask: false })]);
    await k.morning("2026-12-23");
    const r = await k.tell(null, "what about a cake?");
    expect(k.closed()).toBe(true);
    expect(r.focus).not.toContain(ASK);
  });

  it("never beside another question: the grocery question they were asked is answered first", async () => {
    const k = await home({ ...planned, toldAt: null, feedbackAt: WENT, grocery: { askedAt: WENT } }, [read({ answers_ask: false })]);
    expect((await k.op("status", {})).focus).not.toContain(ASK);
  });

  it("answered or skipped, it is never asked again", async () => {
    for (const setup of [{ ...planned, handedOut: [], answered: [...MEAL_IDS, "special"] }, { ...planned, handedOut: [], skipped: ["special"] }]) {
      const k = await home(setup);
      expect((await k.tell(null, "we had dal today")).focus).not.toContain(ASK);
      expect((await k.morning("2026-12-23")).messages.join("\n")).not.toContain(ASK);
    }
  });
});

describe("a home that said to skip the questions and got its plan", () => {
  it("the questions stay paused, all but this one; a no closes it", async () => {
    // Dinner was never answered either: it stays paused.
    const k = await home({ ...paused, answered: MEAL_IDS.slice(0, 2) });
    const s = await k.op("status", {});
    expect(s.done).toBe(false);
    for (const part of [PAUSED, LATE_SPECIAL, ASK]) expect(s.focus).toContain(part);
    const r = await k.tell(ASK, "no");
    expect(k.setupOf().answered).toContain("special");
    expect(r.focus).not.toContain(ASK);
    expect(r.focus).toContain(PAUSED);
  });

  it("when it was the last one open, setup goes on to the first plan", async () => {
    const k = await home(paused);
    expect((await k.op("status", {})).focus).toContain(ASK);
    expect((await k.tell(ASK, "no")).act_now).toBe(true);
  });

  it("paused with no plan made yet: none is asked", async () => {
    const k = await home(paused);
    k.kit.sqlite.run("DELETE FROM slot_days");
    expect((await k.op("status", {})).focus).not.toContain(ASK);
  });
});
