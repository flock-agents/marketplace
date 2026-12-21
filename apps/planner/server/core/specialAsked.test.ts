// "Anything special?" (allergies) closes only when it was really put to the family and they replied, or when they gave the answer
// themselves (22 Dec release): two replies while the Butler never asked it, two failed reads, or one reply with the Butler's own
// line missing each closed it unasked, and the first plan was made without it. A real ask still counts, two at most.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import type { ModelCall, ModelRequest } from "../model";
import { readPrompt } from "./read";
import { setupStatus } from "./setup";

const NOW = new Date("2026-12-07T10:00:00");
const MEAL_IDS = ["familyBreakfast", "familyLunch", "familyDinner"];
const ASK = "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?";
/** The same question with hardly a word of it. */
const REWORDED = "Kisi ko kisi cheez se allergy hai, ya koi parhez?";
const read = (more: object = {}) => ({ touches: [], answered: [], saved: [], plan_ok: false, answers_ask: true, ...more });

/** Lines as Flock passes them: each id starts with when it was said, each later than the last. */
let clock = NOW.getTime();
const line = (who: string, text: string) => ({ id: `${(clock += 1_000)}-x`, who, text });
const butler = (text: string) => line("Butler", text);
const asha = (text: string) => line("Asha", text);

async function asking(reads: unknown[], setup: object = {}) {
  const model = fakeModel({ read: reads, reply: [{ message: "Poha.", question: "" }], score: [allPass([])],
    plan: [(req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) })] });
  const flock = { down: false };
  const call = (async (req: ModelRequest) => (flock.down ? { ok: false, code: "unavailable", message: "down" } : model(req))) as ModelCall;
  const k = await boot({ model: call, now: () => new Date(clock) });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, setup: { ...s.setup, answered: MEAL_IDS, ...setup } }, "test");
  expect((await k.op("status", {})).focus).toContain("Anything special");
  const setupOf = () => k.planner.week.households.load().setup;
  return { ...k, model, flock, setupOf, tell: (...chat: object[]) => k.op("tell", { chat }),
    closed: () => [...setupOf().answered, ...setupOf().skipped].includes("special"),
    step: () => setupStatus({ stored: k.planner.week.households.load(), facts: { people: [], cookName: null, hasCook: false }, apps: { named: [], connected: [] }, now: NOW }).step.do };
}

describe("never closed unasked", () => {
  it("A: replies while the Butler said something else never count, however many", async () => {
    const k = await asking([read({ answers_ask: false }), read(), read({ answers_ask: false })]);
    for (const [b, a] of [["Got it, noted.", "one sec"], ["Sure, take your time.", "we had poha today"], ["Nice!", "back now"]]) {
      const r = await k.tell(butler(b!), asha(a!));
      expect(k.closed()).toBe(false);
      expect(r.focus).toContain("Anything special");
    }
    expect(k.step()).toBe("confirm");
  });

  it("B: a failed read never counts, asked or not; the lines read later close it", async () => {
    const k = await asking([read()]);
    k.flock.down = true;
    for (const text of ["one sec", "nothing special", "hello?"]) {
      const r = await k.tell(butler(ASK), asha(text));
      expect(r.detail.not_read_yet).toBe(true);
      // What they said may be the answer: the question is not handed out again with it.
      expect(JSON.stringify(r)).not.toContain("Anything special");
      expect(r.error).toContain("ask nothing with it");
      expect(k.setupOf().asks?.special?.n).toBe(0);
    }
    expect(k.closed()).toBe(false);
    k.flock.down = false;
    await k.tell(butler(ASK), asha("nothing special"));
    expect(k.setupOf().answered).toContain("special");
  });

  it("C: with the Butler's own line not passed on, a reply leaves it open, unless it is the answer itself", async () => {
    const k = await asking([read(), read(), read({ answered: ["special"] })]);
    await k.tell(asha("we had poha today"));
    await k.tell(asha("ok"));
    expect(k.closed()).toBe(false);
    await k.tell(asha("nobody has any allergy, we eat everything"));
    expect(k.setupOf().answered).toContain("special");
    expect(k.step()).toBe("first_plan");
  });

  it("what they said before it was asked never closes it, also when the read lists it as answered", async () => {
    const k = await asking([read({ answered: ["special"] })]);
    await k.op("tell", { chat: [{ id: `${NOW.getTime() - 60_000}-x`, who: "Asha", text: "we eat everything" }] });
    expect(k.closed()).toBe(false);
  });
});

describe("never a question without end", () => {
  it("asked and ignored twice: closed on the second, the first plan is next", async () => {
    const k = await asking([read({ answers_ask: false })]);
    await k.tell(butler(ASK), asha("can you plan my son's birthday party?"));
    expect(k.closed()).toBe(false);
    // A turn in between where it was not asked is no ask.
    await k.tell(butler("Happy to help with the party."), asha("thanks"));
    expect(k.closed()).toBe(false);
    await k.tell(butler(ASK), asha("what about a cake?"));
    expect(k.setupOf().skipped).toContain("special");
    expect(k.step()).toBe("first_plan");
  });

  it("asked in other words or another language and ignored twice: the read says it was asked, so it counts the same", async () => {
    const k = await asking([read({ answers_ask: false, asked: ["special"] })]);
    await k.tell(butler(REWORDED), asha("can you plan my son's birthday party?"));
    expect(k.setupOf().asks?.special?.n).toBe(1);
    await k.tell(butler(REWORDED), asha("what about a cake?"));
    expect(k.setupOf().skipped).toContain("special");
  });

  it("asked twice in the same words, its lines passed with no ids: both asks count", async () => {
    const k = await asking([read({ answers_ask: false })]);
    await k.op("tell", { lines: [{ who: "Butler", text: ASK }, { who: "Asha", text: "one sec" }] });
    await k.op("tell", { lines: [{ who: "Butler", text: ASK }, { who: "Asha", text: "back now" }] });
    expect(k.setupOf().skipped).toContain("special");
  });

  it("one bare no closes it, in the Butler's words or the planner's", async () => {
    for (const [ask, r] of [[ASK, read()], [REWORDED, read({ asked: ["special"] })]] as const) {
      const k = await asking([r]);
      await k.tell(butler(ask), asha("no"));
      expect(k.setupOf().answered).toContain("special");
      expect(k.step()).toBe("first_plan");
    }
  });

  it("the same \"no\" said earlier to something else is still read as the answer now", async () => {
    const k = await asking([read({ answers_ask: false }), read()]);
    await k.tell(butler("Shall I tell you a food joke?"), asha("no"));
    expect(k.closed()).toBe(false);
    // Read a moment ago by the clock the lines carry: the next "no" was said after it.
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, setup: { ...s.setup, chat: s.setup.chat.map((l) => ({ ...l, at: new Date(clock).toISOString() })) } }, "test");
    await k.tell(butler(ASK), asha("no"));
    expect(k.setupOf().answered).toContain("special");
  });

  it("the same \"no\" said long ago, its line no longer kept, is still read as the answer now", async () => {
    const k = await asking([read({ answers_ask: false }), ...Array.from({ length: 12 }, () => read({ answers_ask: false })), read()]);
    // Each line kept is read when it was said, by the clock the lines carry.
    const readNow = () => { const s = k.planner.week.households.load(); k.planner.week.households.save({ ...s, setup: { ...s.setup, chat: s.setup.chat.map((l) => ({ ...l, at: new Date(Number(l.id!.split("-")[0])).toISOString() })) } }, "test"); };
    await k.tell(butler("Shall I tell you a food joke?"), asha("no"));
    readNow();
    for (let n = 0; n < 12; n++) { await k.tell(butler(`Noted ${n}.`), asha(`something else ${n}`)); readNow(); }
    expect(k.setupOf().chat.some((l) => l.text === "no")).toBe(false);
    expect(k.closed()).toBe(false);
    await k.tell(butler(ASK), asha("no"));
    expect(k.setupOf().answered).toContain("special");
    expect(k.step()).toBe("first_plan");
  });

  it("the very same line passed twice is still read once", async () => {
    const k = await asking([read({ answers_ask: false })]);
    const said = asha("one sec");
    await k.tell(butler(ASK), said);
    await k.op("tell", { lines: [{ who: "Asha", text: "one sec" }] });
    await k.tell(said);
    expect(k.model.purposes().filter((p) => p === "read").length).toBe(1);
  });

  it("a family that asks for a plan while it is open gets one", async () => {
    const k = await asking([read({ answers_ask: false })]);
    await k.tell(butler("Got it."), asha("what should we make today?"));
    const plan = await k.op("plan", { from: "2026-12-07", days: 1 });
    expect(plan.ok).toBe(true);
    expect(plan.message).toContain("Poha");
    expect(k.closed()).toBe(false);
  });
});

describe("a failed read, then Flock's own pass of the same lines", () => {
  it("read then, with a question next: the status wakes the agent for it, until the next tell", async () => {
    const k = await asking([read({ answers_ask: false })]);
    const said = asha("one sec");
    k.flock.down = true;
    await k.op("tell", { lines: [said], chat: [said] });
    expect((await k.op("status", {})).act_now).toBeUndefined();
    k.flock.down = false;
    await k.tell(said);
    const s = await k.op("status", {});
    expect(s.act_now).toBe(true);
    expect(s.focus).toContain("Anything special");
    // The woken agent asked: its line alone ends the wake.
    await k.tell(butler(ASK));
    expect((await k.op("status", {})).act_now).toBeUndefined();
  });

  it("the agent's own call that is read never wakes it again, nor does a pass with no failure before it", async () => {
    const k = await asking([read({ answers_ask: false })]);
    await k.tell(asha("one sec"));
    expect((await k.op("status", {})).act_now).toBeUndefined();
    k.flock.down = true;
    const said = asha("hello");
    await k.op("tell", { lines: [said] });
    k.flock.down = false;
    await k.op("tell", { lines: [said] });
    expect((await k.op("status", {})).act_now).toBeUndefined();
  });
});

describe("a home in the middle of setup on 5.6.2", () => {
  const at = "2026-12-07T09:00:00.000Z";
  const old = { handedOut: ["special"], handedAt: { special: at }, handedAsk: { special: ASK }, asks: { special: { n: 1, since: at } } };
  it("its counted ask stays, a reply that was not to the question leaves it open, and its next real ask is the last", async () => {
    const k = await asking([read({ answers_ask: false })], old);
    await k.tell(butler("Got it."), asha("one sec"));
    expect(k.closed()).toBe(false);
    await k.tell(butler(ASK), asha("later"));
    expect(k.setupOf().skipped).toContain("special");
  });
  it("a no to it goes on to the first plan", async () => {
    const k = await asking([read()], old);
    await k.tell(butler(ASK), asha("no"));
    expect(k.step()).toBe("first_plan");
  });
});

it("the read is told when it was asked, and what counts as the answer", () => {
  const { system, schema } = readPrompt({ household: { tree: [], routine: { meals: [] } } as never, today: "2026-12-07", lines: [], recent: [], planned: [], open: [] });
  expect(system).toContain("\"asked\"");
  expect(system).toContain("\"special\" goes in \"answered\" only");
  expect((schema as { properties: Record<string, unknown> }).properties.asked).toBeDefined();
});
