// The short setup (5.6.1-beta.6, owner 17 Dec): before the first plan only the one meals question and "anything special?" are
// asked, then (as before) the planner's own follow-ups and a child's name (no prep question since 18 Dec). Who cooks, the cook's days, who
// decides, who eats where, the children's food and box and the grocery apps are never asked before the plan. No setup question
// is asked more than twice: after the second ask with no answer read for it, it is closed and the flow moves on.
import { describe, expect, it } from "bun:test";
import { ASSISTANT, emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { CHILD_NAME_ID, MAX_ASKS, SETUP_OFFER, openSetupQuestions, ownQuestionId, restartSetup, setupStatus, type StatusInput } from "./setup";
import { capAsks, countAsks } from "./cycle";
import { QUESTIONS, ROUNDS } from "../setupQuestions";
import { PLAN_DURING_SETUP, setupFocus } from "../setupFocus";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";

const MEALS_ASK = "What do you usually eat for breakfast, lunch and dinner? Recall what you had in the last few days too. A voice note works best.";
const CUT = ["whoCooks", "cook", "otherDays", "roles", "lunchWhere", "childSame", "childMeals"];
const MEAL_IDS = ["familyBreakfast", "familyLunch", "familyDinner"];
const NOW = new Date("2026-12-01T10:00:00");
const input = (stored: Stored, facts: Partial<StatusInput["facts"]> = {}, apps: Partial<StatusInput["apps"]> = {}): StatusInput => ({
  stored, facts: { people: [{ name: "Asha", child: false }, { name: "Kid", child: true }], cookName: "Sunita", hasCook: true, ...facts },
  apps: { named: [], connected: [], ...apps }, now: NOW });
const home = (setup: Partial<Stored["setup"]> = {}): Stored => ({ household: emptyHousehold(), setup: { ...emptySetup(), ...setup } });

describe("the short setup's order", () => {
  it("a new home is asked the one meals question first, as worded, even with a cook and a child in the facts", () => {
    const s = setupStatus(input(home()));
    expect(s.step).toEqual({ do: "ask", ids: MEAL_IDS, ask: MEALS_ASK });
    expect(setupFocus(s).focus).toContain(MEALS_ASK);
    expect(setupFocus(s).act_now).toBeUndefined();
  });

  it("no grocery step before the plan, whatever the apps", () => {
    for (const apps of [{}, { named: ["zepto"] }, { named: ["zepto"], connected: [] }]) {
      const s = setupStatus(input(home(), {}, apps));
      expect(s.step.do).toBe("ask");
      expect(s.groceryAsk).toBeUndefined();
    }
  });

  it("a skipped meal drops out of the wording", () => {
    const s = setupStatus(input(home({ skipped: ["familyBreakfast"] })));
    expect(s.step).toEqual({ do: "ask", ids: ["familyLunch", "familyDinner"], ask: "What do you usually eat for lunch and dinner? Recall what you had in the last few days too. A voice note works best." });
    const one = setupStatus(input(home({ skipped: ["familyBreakfast", "familyLunch"] })));
    expect(one.step).toEqual({ do: "ask", ids: ["familyDinner"], ask: "What do you usually eat for dinner? Recall what you had in the last few days too. A voice note works best." });
  });

  it("the meals answered: \"anything special?\", then the first plan", () => {
    const s = setupStatus(input(home({ answered: MEAL_IDS })));
    expect(s.step.do).toBe("confirm");
    expect(s.handOut).toEqual(["special"]);
    const p = setupStatus(input(home({ answered: [...MEAL_IDS, "special"] })));
    expect(p.step.do).toBe("first_plan");
  });

  it("the planner's own follow-up and a child's name still come before the plan", () => {
    const own = setupStatus(input(home({ answered: [...MEAL_IDS, "special"], questions: [{ text: "Is Kid's tiffin the same every day?", at: "x" }] })));
    expect(own.step).toEqual({ do: "ask", ids: [ownQuestionId("Is Kid's tiffin the same every day?")] });
    const st = home({ answered: [...MEAL_IDS, "special"] });
    st.household.tree.push({ id: "toddler", kind: "person", name: "my toddler", about: [], needs: [], presence: { usuallyHome: true }, said: [] } as never);
    const child = setupStatus(input(st));
    expect(child.step.do).toBe("confirm");
    expect(child.handOut).toContain(CHILD_NAME_ID);
  });

  it("the cut questions are gone from the rounds, the manifest and the reader's open questions", () => {
    expect(ROUNDS).toEqual([{ name: "meals", ids: MEAL_IDS }]);
    for (const id of CUT) expect(QUESTIONS.some((q) => q.id === id)).toBe(false);
    const open = openSetupQuestions(home()).map((q) => q.id);
    for (const id of CUT) expect(open).not.toContain(id);
    expect(open).toEqual(expect.arrayContaining(MEAL_IDS));
  });

  it("a home waiting on who cooks, or on the grocery question, under the old order goes on with the meals question", () => {
    const old = setupStatus(input(home({ answered: ["apps"], recall: { lunchWhere: "Who carries lunch?" }, handedOut: ["lunchWhere"] })));
    expect(old.step).toEqual({ do: "ask", ids: MEAL_IDS, ask: MEALS_ASK });
    const grocery = setupStatus(input(home({ grocery: { askedAt: "2026-11-30T10:00:00.000Z" } as never })));
    expect(grocery.step).toEqual({ do: "ask", ids: MEAL_IDS, ask: MEALS_ASK });
    const midway = setupStatus(input(home({ answered: ["apps", "whoCooks", "cook", "familyBreakfast", "familyLunch", "familyDinner"] })));
    expect(midway.step.do).toBe("confirm");
  });

  it("a restart follows the new order and asks again from a clean count", () => {
    const st = home({ answered: ["apps", "whoCooks", ...MEAL_IDS, "special"], firstPlan: { from: "2026-12-01", to: "2026-12-03" }, asks: { familyBreakfast: { n: 1 } } });
    const again = restartSetup(st.setup, "2026-12-02T10:00:00.000Z");
    expect(again.asks).toEqual({});
  });
});

describe("no question asked more than twice", () => {
  const at = "2026-12-01T10:00:00.000Z";
  const reply = (text: string) => ({ who: "Asha", text });
  const asked = (text: string) => ({ who: ASSISTANT, text });

  it("a reply after the ask counts it once; the second unanswered ask closes it", () => {
    const one = countAsks({ ...emptySetup(), asks: { special: { n: 0, since: at } } }, [asked("Anything special?"), reply("hmm")]);
    expect(one.asks.special).toEqual({ n: 1 });
    expect(one.capped).toEqual([]);
    const two = countAsks({ ...emptySetup(), asks: { special: { n: 1, since: at } } }, [reply("not sure")]);
    expect(two.asks.special).toEqual({ n: MAX_ASKS });
    expect(two.capped).toEqual(["special"]);
  });

  it("a line said before the ask never counts (Flock's ids carry the time)", () => {
    const early = { who: "Asha", text: "plan my meals", id: `${Date.parse(at) - 60_000}-a` };
    expect(countAsks({ ...emptySetup(), asks: { familyDinner: { n: 0, since: at } } }, [early]).asks.familyDinner).toEqual({ n: 0, since: at });
  });

  it("a capped question is closed: a round or extra as skipped, a meal as answered (still planned), the planner's own as closed", () => {
    const q = "Is the tiffin the same every day?";
    const setup = { ...emptySetup(), questions: [{ text: q, at }], handedOut: ["special"], asks: { special: { n: 2 }, familyDinner: { n: 2 }, [ownQuestionId(q)]: { n: 2 } } };
    const out = capAsks(setup, ["special", "familyDinner", ownQuestionId(q)], at);
    expect(out.skipped).toEqual(["special"]);
    expect(out.answered).toEqual(["familyDinner"]);
    expect(out.questions[0]!.closed).toBe(at);
    expect(out.handedOut).toEqual([]);
    expect(out.asks).toEqual({});
  });

  async function fresh(read: unknown[]) {
    const model = fakeModel({ read });
    const k = await boot({ model, now: () => NOW });
    return k;
  }
  const setupOf = (k: Awaited<ReturnType<typeof boot>>) => k.planner.week.households.load().setup;

  it("the meals question asked twice with no answer read moves on to \"anything special?\"", async () => {
    const k = await fresh([{ touches: [], answered: [], saved: [], plan_ok: false }]);
    expect((await k.op("status", {})).focus).toContain(MEALS_ASK);
    await k.op("tell", { lines: [asked(MEALS_ASK), reply("hello")] });
    expect(setupOf(k).asks?.familyDinner?.n).toBe(1);
    expect((await k.op("status", {})).focus).toContain(MEALS_ASK);
    const r = await k.op("tell", { lines: [asked(MEALS_ASK), reply("what?")] });
    expect(setupOf(k).answered).toEqual(expect.arrayContaining(MEAL_IDS));
    expect(setupOf(k).skipped).not.toContain("familyDinner");
    expect(r.focus).toContain("Anything special");
  });

  it("failed reads count too: \"anything special?\" is not asked a third time", async () => {
    const k = await fresh([]);
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, setup: { ...s.setup, answered: MEAL_IDS } }, "test");
    expect((await k.op("status", {})).focus).toContain("Anything special");
    const first = await k.op("tell", { lines: [asked("Anything special?"), reply("one sec")] });
    expect(first.detail.not_read_yet).toBe(true);
    expect(setupOf(k).asks?.special?.n).toBe(1);
    await k.op("tell", { lines: [asked("Anything special?"), reply("let me think")] });
    expect(setupOf(k).skipped).toContain("special");
    expect(setupStatus({ stored: k.planner.week.households.load(), facts: { people: [], cookName: null, hasCook: false }, apps: { named: [], connected: [] }, now: NOW }).step.do).toBe("first_plan");
  });
});

describe("the ask that opened the setup (17 Dec fix)", () => {
  it("\"help me plan the veggies for a week\" as the setup's first line gets the meals question, never a quick plan", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: false, plan_range: { from: "2026-12-01", to: "2026-12-07" } }] });
    const k = await boot({ model, now: () => NOW });
    const r = await k.op("tell", { lines: [{ id: `${NOW.getTime() + 1000}-a`, who: "Asha", text: "help me plan the veggies for a week" }] });
    // No plan was made: only the read ran, nothing is planned, no offer to go on.
    expect(model.purposes().filter((p) => p !== "read")).toEqual([]);
    expect(k.planner.week.plans.list("2026-12-01", "2026-12-07")).toEqual([]);
    expect(String(r.message ?? "")).not.toContain(SETUP_OFFER);
    const setup = k.planner.week.households.load().setup;
    expect(setup.offer ?? null).toBeNull();
    expect(setup.firstPlan ?? null).toBeNull();
    // The focus asks the first question.
    expect(r.focus).toContain(MEALS_ASK);
    expect(r.done).toBe(false);
  });
});

describe("the focus while asking: planning never takes the questions' place (17 Dec wording)", () => {
  it("PLAN_DURING_SETUP is in the asking focus and the confirms' focus, with the opening ask answered by the next question", () => {
    expect(PLAN_DURING_SETUP).toContain("The ask that opened this setup (help with meals, a week's plan, the veggies or groceries to order, a child's food, in any words) is not such an ask: it is answered by asking the next question, never by a plan.");
    const asking = setupFocus(setupStatus(input(home())));
    expect(asking.focus).toContain(PLAN_DURING_SETUP);
    const confirms = setupFocus(setupStatus(input(home({ answered: MEAL_IDS }))));
    expect(confirms.focus).toContain("Anything special");
    expect(confirms.focus).toContain(PLAN_DURING_SETUP);
    // Never once the first plan is out.
    expect(setupFocus(setupStatus(input(home({ answered: [...MEAL_IDS, "special"], firstPlan: { from: "2026-12-02", to: "2026-12-04" } })))).focus).not.toContain(PLAN_DURING_SETUP);
  });
});
