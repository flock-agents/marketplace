// The decision scorer (decide.ts): a range is scored by Flock's decision model in as few calls as its question cap allows, the
// failing items get short reasons from one text call (passing ones none), a missing decision model is said plainly, and the
// scorer is the one the tier table or PLANNER_SCORER picks.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { sdkDecide, type Decide, type DecideRequest, type DecisionAnswer } from "../model";
import { fakeModel } from "./fakeModel.fixture";
import { MAX_QUESTIONS } from "./decide";
import { SCORER, scorerOf } from "./tiers";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
const need = (id: string, text: string) => ({ id, text, meals: [], hard: false, said: { quote: text } });
const person = (id: string, name: string, needs: object[]) => ({ id, kind: "person", name, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [] });
const HOME = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], needs: [need("veg", "vegetarian")], presence: { usuallyHome: true }, said: [] },
    person("asha", "Asha", [need("a-oil", "low oil")]), person("ravi", "Ravi", []), person("mira", "Mira", [need("m-soft", "soft food")]),
  ],
  routine: { meals: [{ name: "Lunch", usual: "roti and a sabzi" }, { name: "Dinner", usual: "rice and dal" }],
    where: [{ who: "mira", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "out" }],
    cooks: [{ cook: "Asha", days: "every day", meals: ["Lunch", "Dinner"], time: "an hour" }], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const ALL = ["asha", "ravi", "mira"];
const meal = (date: string, m: string, dishes: string[], who: string[]): PlannedMeal & { id: string } =>
  ({ id: `${date}|${m}`, date, meal: m, status: "cook", dishes, plates: who.map((w) => ({ who: w, dishes })), cook: "Asha" });
const day = (date: string) => [meal(date, "Lunch", ["Phulka", "Bhindi sabzi"], ["asha", "ravi"]), meal(date, "Dinner", ["Rice", "Moong dal"], ALL)];
const REPLY = { message: "", question: "" };

/** A fake decision model: every score question at `level(instructions)` (3.5 unless said), every yes-or-no at 0.9. */
function fakeDecider(level: (instructions: string) => number = () => 3.5): Decide & { calls: DecideRequest[] } {
  const calls: DecideRequest[] = [];
  const decide = (async (req: DecideRequest) => {
    calls.push(req);
    const answers: Record<string, DecisionAnswer> = Object.fromEntries(Object.entries(req.questions).map(([name, q]) => [name,
      q.type === "noul" ? { type: "noul", noul: 0.9 } : { type: "score", score: level(q.instructions), probabilities: {}, confidence: 0.8 }] as const));
    return { ok: true, answers, model: "fake-decider" };
  }) as Decide & { calls: DecideRequest[] };
  decide.calls = calls;
  return decide;
}

async function home(model: ReturnType<typeof fakeModel>, decide?: Decide, scorer: "llm" | "decide" = "decide") {
  const k = await boot({ model, now: NOW, ...(decide ? { decide } : {}), scorer });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: HOME as never }, "test");
  return k;
}

describe("the decision scorer", () => {
  it("scores a day in one decision call: a plate per person at each meal, a session, variety and each need; no text call when all pass", async () => {
    const decide = fakeDecider();
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], reply: [REPLY] });
    const k = await home(model, decide);
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(r.ok).not.toBe(false);
    expect(decide.calls).toHaveLength(1);
    expect(model.purposes()).toEqual(["plan", "reply"]);
    const q = Object.values(decide.calls[0].questions);
    // 2 plates at lunch (Mira is out), 3 at dinner, Asha's one session, variety, 3 needs.
    expect(q.filter((x) => x.type === "score")).toHaveLength(7);
    expect(q.filter((x) => x.type === "noul")).toHaveLength(3);
    expect(q[0].instructions).toContain("Asha's plate at 2026-12-03 Lunch: Phulka, Bhindi sabzi. Their needs here: vegetarian; low oil.");
    expect(decide.calls[0].task).toBe("plan");
    const state = decide.calls[0].state;
    expect(state).toContain("Who eats each meal, their plate and their needs:");
    expect(state).not.toContain("mira (Mira): Phulka");
    const kept = k.rows("slot_days").map((x) => JSON.parse(x.scores));
    expect(kept[1].plates.map((p: { who: string; score: number }) => [p.who, p.score])).toEqual([["asha", 8.8], ["ravi", 8.8], ["mira", 8.8]]);
  });

  it("a failing plate gets its reasons from one text call (passing plates none), and the revise works from them", async () => {
    // Bhindi sabzi fried in oil breaks Asha's low oil need on the first lunch; the revised lunch passes.
    const decide = fakeDecider((t) => (t.startsWith("Asha's plate") && t.includes("Bhindi fry") ? 0.4 : 3.5));
    const fried = [meal("2026-12-03", "Lunch", ["Phulka", "Bhindi fry"], ["asha", "ravi"]), day("2026-12-03")[1]];
    const model = fakeModel({
      plan: [{ meals: fried }], revise: [{ meals: [day("2026-12-03")[0]] }], reply: [REPLY],
      reasons: [(req: { user: string }) => ({ items: [{ name: /- (plate_\d+): Asha's plate/.exec(req.user)![1], why: "Bhindi fry is deep fried; Asha eats low oil: a dry bhindi sabzi fits", meals: ["2026-12-03 Lunch"] }] })],
    });
    const k = await home(model, decide);
    await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(model.purposes()).toEqual(["plan", "reasons", "revise", "reply"]);
    const reasons = model.calls[1];
    expect(reasons.tier).toBe("fast");
    const failed = reasons.user.split("Failed items")[1];
    expect(failed.match(/^- /gm)).toHaveLength(1);
    expect(failed).toContain("Asha's plate at 2026-12-03 Lunch: Phulka, Bhindi fry (rated \"breaks a need of theirs, or is not a meal for them\")");
    expect(model.calls[2].user).toContain("Bhindi fry is deep fried; Asha eats low oil");
    expect(decide.calls).toHaveLength(2);
    // The second round scores only the changed lunch's plates; the dinner's are kept.
    expect(Object.values(decide.calls[1].questions).filter((q) => q.instructions.includes("'s plate at"))).toHaveLength(2);
    expect(k.planner.week.plans.list("2026-12-03", "2026-12-03").find((m) => m.meal === "Lunch")!.dishes).toEqual(["Phulka", "Bhindi sabzi"]);
  });

  it(`a range of more than ${MAX_QUESTIONS} questions goes in the fewest calls, in parallel`, async () => {
    const decide = fakeDecider();
    const model = fakeModel({ plan: [{ meals: [...day("2026-12-03"), ...day("2026-12-04"), ...day("2026-12-05")] }], reply: [REPLY] });
    const k = await home(model, decide);
    await k.op("plan", { from: "2026-12-03", days: 3 });
    // 16 plates (Mira is home for Saturday lunch), 3 sessions, variety and 3 needs: 23 questions, 2 calls, the same state in each.
    const sizes = decide.calls.map((c) => Object.keys(c.questions).length);
    expect(sizes).toEqual([20, 3]);
    expect(decide.calls[0].state).toBe(decide.calls[1].state);
  });

  it("no decision model is said plainly: the plan is not scored by the LLM instead", async () => {
    const off: Decide = async () => ({ ok: false, code: "unavailable", message: "The decision model is off." });
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], score: [{}], reply: [REPLY] });
    const k = await home(model, off);
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(model.purposes()).toEqual(["plan"]);
    expect(JSON.stringify(r)).toContain("unavailable");
  });

  it("the switch: the tier table's scorer (the LLM's) unless PLANNER_SCORER names one", async () => {
    expect(SCORER).toBe("llm");
    expect(scorerOf(undefined)).toBe("llm");
    expect(scorerOf("decide")).toBe("decide");
    expect(scorerOf("llm")).toBe("llm");
    expect(scorerOf("other")).toBe(SCORER);
    const decide = fakeDecider();
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], score: [{ meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] }], reply: [REPLY] });
    const k = await home(model, decide, "llm");
    await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(model.purposes()).toEqual(["plan", "score", "reply"]);
    expect(decide.calls).toHaveLength(0);
  });

  it("the SDK's decide: absent on an older Flock is unavailable; present, it is sent the state, questions and task only", async () => {
    const req: DecideRequest = { state: "s", questions: { q: { type: "noul", instructions: "ok?" } }, task: "plan", purpose: "score" };
    expect(await sdkDecide({ model: { json: () => null } })(req)).toMatchObject({ ok: false, code: "unavailable" });
    let sent: unknown;
    const r = await sdkDecide({ model: { decide: async (x: unknown) => { sent = x; return { ok: true, answers: {}, model: "m" }; } } })(req);
    expect(r.ok).toBe(true);
    expect(sent).toEqual({ state: "s", questions: req.questions, task: "plan" });
  });
});
