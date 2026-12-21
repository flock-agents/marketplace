// A handed-out question closes only on a reply that answers it (owner, 19 Dec): live, "anything special?" was met with "hey can
// you plan my sons birthday party? arjun turns 7 on 10th jan", the question closed on that line and the 3-day plan went out on top
// of the birthday talk. A bare "no" or "nothing special" is still an answer; a line about something else entirely leaves the
// question open and owed, and a later real answer closes it.
import { describe, expect, it } from "bun:test";
import { ASSISTANT, emptySetup } from "./householdStore";
import { answersAsk, closeHandedOut } from "./cycle";
import { readPrompt } from "./read";
import { setupStatus } from "./setup";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";

const NOW = new Date("2026-12-01T10:00:00");
const MEAL_IDS = ["familyBreakfast", "familyLunch", "familyDinner"];
const SPECIAL_ASK = "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?";
const BIRTHDAY = "hey can you plan my sons birthday party? arjun turns 7 on 10th jan";
const asked = { who: ASSISTANT, text: SPECIAL_ASK };
const reply = (text: string) => ({ who: "Asha", text });
const read = (more: object = {}) => ({ touches: [], answered: [], saved: [], plan_ok: false, asked: ["special"], ...more });
const noPlan = { touches: [], planOk: false, planQuestion: null, ratings: [] };

describe("closeHandedOut holds a question open when the read says the lines are about something else", () => {
  const setup = { ...emptySetup(), handedOut: ["special", "connectLater"] };
  const askedBoth = { asked: ["special", "connectLater"], answered: [] };
  it("not an answer: nothing closes, every handed-out question stays open", () => {
    expect(closeHandedOut(setup, [reply(BIRTHDAY)], false, askedBoth)).toEqual({ closed: [], open: ["special", "connectLater"] });
  });
  it("an answer closes them as before (the default when the read gives no verdict)", () => {
    expect(closeHandedOut(setup, [reply("nothing special")], true, askedBoth).closed).toEqual(["special", "connectLater"]);
    expect(closeHandedOut(setup, [reply("no")], true, askedBoth).closed).toEqual(["special", "connectLater"]);
  });
  it("answersAsk: the read's verdict, or feedback on the plan", () => {
    expect(answersAsk({ answersAsk: false, ...noPlan })).toBe(false);
    expect(answersAsk({ answersAsk: true, ...noPlan })).toBe(true);
    expect(answersAsk({ answersAsk: false, ...noPlan, planOk: true })).toBe(true);
  });
  it("the read is told a bare no is an answer and a birthday party is not", () => {
    const { system, schema } = readPrompt({ household: { tree: [], routine: { meals: [] } } as never, today: "2026-12-01", lines: [], recent: [], planned: [], open: [] });
    expect(system).toContain("\"answers_ask\"");
    expect(system).toContain("\"nope that's it\"");
    expect(system).toContain("birthday party");
    expect((schema as { properties: Record<string, unknown> }).properties.answers_ask).toBeDefined();
  });
});

describe("\"anything special?\" through tell", () => {
  async function asking(reads: unknown[]) {
    const model = fakeModel({ read: reads });
    const k = await boot({ model, now: () => NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, setup: { ...s.setup, answered: MEAL_IDS } }, "test");
    expect((await k.op("status", {})).focus).toContain("Anything special");
    return k;
  }
  const setupOf = (k: Awaited<ReturnType<typeof boot>>) => k.planner.week.households.load().setup;
  const step = (k: Awaited<ReturnType<typeof boot>>) =>
    setupStatus({ stored: k.planner.week.households.load(), facts: { people: [], cookName: null, hasCook: false }, apps: { named: [], connected: [] }, now: NOW }).step.do;

  it("an unrelated reply keeps it open: not answered, still handed out, and no first plan is due", async () => {
    const k = await asking([read({ answers_ask: false })]);
    await k.op("tell", { lines: [asked, reply(BIRTHDAY)] });
    expect(setupOf(k).answered).not.toContain("special");
    expect(setupOf(k).skipped).not.toContain("special");
    expect(setupOf(k).handedOut).toContain("special");
    expect(step(k)).toBe("confirm");
    expect(setupOf(k).firstPlan ?? null).toBeNull();
  });

  for (const text of ["nothing special", "no"]) {
    it(`"${text}" closes it and the first plan is next`, async () => {
      const k = await asking([read({ answers_ask: true })]);
      await k.op("tell", { lines: [asked, reply(text)] });
      expect(setupOf(k).answered).toContain("special");
      expect(setupOf(k).handedOut ?? []).not.toContain("special");
      expect(step(k)).toBe("first_plan");
    });
  }

  it("a real answer closes it", async () => {
    const k = await asking([read({ answers_ask: true, needs: { upsert: [{ node: "household", text: "no onion or garlic on Tuesdays", hard: true, scope: "plate", said: { quote: "no onion garlic on tuesdays", by: "Asha" } }] } })]);
    await k.op("tell", { lines: [asked, reply("no onion garlic on tuesdays")] });
    expect(setupOf(k).answered).toContain("special");
    expect(step(k)).toBe("first_plan");
  });

  it("an unrelated line, then later a real answer: open after the first, closed by the second", async () => {
    const k = await asking([read({ answers_ask: false }), read({ answers_ask: true })]);
    await k.op("tell", { lines: [asked, reply(BIRTHDAY)] });
    expect(setupOf(k).handedOut).toContain("special");
    expect(step(k)).toBe("confirm");
    await k.op("tell", { lines: [asked, reply("nope that's it")] });
    expect(setupOf(k).answered).toContain("special");
    expect(step(k)).toBe("first_plan");
  });
});
