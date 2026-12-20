// Owner 18 Dec: "This was to allow user to confirm what gets saved, but it adds noise. Remove the saved line everywhere." No
// chat answer says "Saved: ..." or "Saved for ...". What is kept is unchanged. Then, the same day: "Why are we hardcoding these
// things. Planner should send to Butler and Butler can use its judgement to answer in its own words for these preferences." The
// planner words no acknowledgement of its own ("Got it.", "The plan already fits that." alone): its answer carries `kept`, the
// facts kept with their scope and whether the plan fits, and `kept_say`, how the Butler answers them in its own words. With
// update_plan owed, `kept` comes with update_plan's answer; before the first plan nothing is noted (the setup's next step follows).
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { ASSISTANT } from "./householdStore";
import { PREP_LINE_START } from "./prep";
import { prepHabits } from "./prepBook";
import { keptSay, UPDATE_PLAN_NEXT } from "./routes";

const NOW = () => new Date("2026-12-08T12:00:00+05:30");
const nothing = { touches: [], answered: [], saved: [] };
const NEED = { node: "household", text: "No onion", meals: [], hard: true, said: { quote: "we don't eat onion" } };
const LUNCH = { date: "2026-12-09", meal: "Lunch", status: "cook", dishes: ["Rice", "Dal"], plates: [{ who: "household", dishes: ["Rice", "Dal"] }] };
const answers: any[] = [];
const seen = (r: any): any => { answers.push(r); return r; };

/** A home whose setup is over: the first plan went out last week and was OK'd. `ahead`: a meal planned tomorrow. */
async function settled(read: object, ahead = false, more: Record<string, unknown[]> = {}) {
  const k = await boot({ model: fakeModel({ read: [read], score: [allPass([LUNCH])], reply: [{ message: "", question: "" }], ...more }), now: NOW });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, setup: { ...s.setup, firstPlan: { from: "2026-12-01", to: "2026-12-03" }, settledAt: "2026-12-01T10:00:00.000Z",
    doneAt: "2026-12-02T10:00:00.000Z" } }, "test");
  if (ahead) k.planner.week.plans.save([LUNCH], "app");
  return k;
}

describe("no fixed acknowledgement: what was kept goes to the Butler as facts (owner 18 Dec)", () => {
  it("a need told in passing, no plan ahead: no message, the need as a fact, and how the Butler answers it", async () => {
    const k = await settled({ ...nothing, needs: { upsert: [NEED] } });
    const r = seen(await k.op("tell", { lines: [{ id: "a", text: "we don't eat onion", who: "Asha" }] }));
    expect(r.message).toBeUndefined();
    expect(r.kept).toEqual({ facts: ["no onion"], plan: null });
    // After the first plan (owner 19 Dec): one reply of the Butler's, with any facts.
    expect(r.kept_say).toBe(keptSay("facts"));
    expect(k.planner.week.households.load().household.tree[0].needs.map((n) => n.text)).toContain("No onion");
  });

  it("a need with a plan ahead: tell notes nothing (the update is owed); update_plan's answer carries it, and that the plan fits", async () => {
    // 5.7 (the slim cycle, owner 20 Dec): the read says whether to re-plan; the Butler writes the change (owner, 21 Dec).
    const k = await settled({ ...nothing, needs: { upsert: [NEED] }, replan: true, change: "we don't eat onion" }, true, { plan: [{ meals: [] }] });
    const r = seen(await k.op("tell", { lines: [{ id: "a", text: "we don't eat onion", who: "Asha" }] }));
    expect(r.message).toBeUndefined();
    expect(r.kept).toBeUndefined();
    expect(r.next).toBe(UPDATE_PLAN_NEXT);
    const done = seen(await k.op("update_plan", { change: "We don't eat onion", ...r.plan_update }));
    expect(done.message).toBeUndefined();
    expect(done.kept).toEqual({ facts: ["no onion"], plan: "already fits" });
    expect(done.kept_say).toBe(keptSay("facts"));
    expect(done.facts.notes).toEqual(["The plan already fits that."]);
  });

  it("a one-time meal change owed: update_plan's answer says the plan changed, with what was asked and its scope", async () => {
    const pasta = { ...LUNCH, dishes: ["Pasta"], plates: [{ who: "household", dishes: ["Pasta"] }] };
    const touch = { date: "2026-12-09", meal: "Lunch", want: "pasta", remove: [], keep: "this_time" };
    const k = await settled({ ...nothing, touches: [touch] }, true, { plan: [{ meals: [pasta] }], revise: [{ meals: [pasta] }], score: [allPass([pasta])] });
    const r = seen(await k.op("tell", { lines: [{ id: "a", text: "make wednesday lunch pasta", who: "Asha" }] }));
    expect(r.message).toBeUndefined();
    expect(r.kept).toBeUndefined();
    // What was kept rides inside plan_update (review 2 I6); the Butler writes the change and its meal (owner, 21 Dec).
    const done = seen(await k.op("update_plan", { change: null, meals: [{ date: "2026-12-09", meal: "Lunch", want: "pasta" }], ...r.plan_update }));
    expect(done.message).toBeUndefined();
    expect(done.facts.changed).toEqual([{ date: "2026-12-09", day: "Wednesday", meal: "Lunch", dishes: "Pasta" }]);
    expect(done.kept).toEqual({ facts: ["Wednesday lunch: pasta, for this Wednesday only"], plan: "changed" });
    expect(done.kept_say).toContain("in the same reply as `facts`");
  });

  it("what a dish on the plan has in it: the fact, nothing planned for it now", async () => {
    const k = await settled({ ...nothing, dish_contents: [{ dish: "Dal", has: ["onion"], not: [], quote: "our dal has onion in it", by: "Asha" }] }, true);
    const r = seen(await k.op("tell", { lines: [{ id: "a", text: "our dal has onion in it", who: "Asha" }] }));
    expect(r.message).toBeUndefined();
    expect(r.kept).toEqual({ facts: ["Dal has onion in it"], plan: null });
    expect(r.plan_update).toBeNull();
  });

  it("a prep habit told in the chat: the habit as a fact, and the habit is kept", async () => {
    const k = await settled({ ...nothing, prep_habits: [{ kind: "batter", item: null, value: "buy", quote: "we buy batter ready" }] });
    const r = seen(await k.op("tell", { lines: [{ id: "a", text: "we buy batter ready", who: "Asha" }] }));
    expect(r.message).toBeUndefined();
    expect(r.kept).toEqual({ facts: ["you buy batter ready"], plan: null });
    expect(prepHabits(k.kit.db as never)).toMatchObject([{ kind: "batter", value: "buy", from: "chat" }]);
  });

  it("a reply to the evening prep line and to Sunday's prep line: the habit as a fact", async () => {
    for (const [line, from] of [["Tonight: soak the rajma for tomorrow's lunch.", "reminder"], [`${PREP_LINE_START} Tuesday: soak the rajma.`, "sunday"]]) {
      const k = await settled({ ...nothing, prep_habits: [{ kind: "soak", item: "rajma", value: "buy", quote: "we use canned rajma" }] });
      const r = seen(await k.op("tell", { lines: [{ id: "q", text: line, who: ASSISTANT }, { id: "a", text: "we use canned rajma", who: "Asha" }] }));
      expect(r.message).toBeUndefined();
      expect(r.kept).toEqual({ facts: ["you use rajma ready, no soaking"], plan: null });
      expect(prepHabits(k.kit.db as never)).toMatchObject([{ kind: "soak", value: "buy", from }]);
    }
  });

  it("one meal for everyone: the fact", async () => {
    const k = await settled({ ...nothing, one_meal: { on: true, quote: "we all eat the same food", by: "Asha" } });
    const r = seen(await k.op("tell", { lines: [{ id: "a", text: "we all eat the same food", who: "Asha" }] }));
    expect(r.kept).toEqual({ facts: ["one meal for everyone, no separate dishes"], plan: null });
    expect(k.planner.week.households.load().household.routine.oneMeal).toBeTruthy();
  });

  it("before the first plan, a fact told in passing: nothing of tell's own and no note, the setup's focus asks next", async () => {
    const k = await boot({ model: fakeModel({ read: [{ ...nothing, needs: { upsert: [NEED] } }] }), now: NOW });
    const r = seen(await k.op("tell", { lines: [{ id: "a", text: "we don't eat onion", who: "Asha" }] }));
    expect(r.message).toBeUndefined();
    expect(r.kept).toBeUndefined();
    expect(String(r.focus)).toContain("Ask next");
  });

  it("how the Butler is told: its own words, one short line, never \"saved\", no list, no question, never a second message", () => {
    for (const opens of [false, true, "facts"] as const) {
      const say = keptSay(opens);
      expect(say).toContain("in your own words");
      expect(say).toContain("never the word \"saved\"");
      expect(say).toContain("no question");
      expect(say).toMatch(/never (a separate message|as a message of their own)/);
    }
  });

  it("no answer above says Saved or Got it, and none answers a fact with nothing at all", () => {
    expect(answers.length).toBeGreaterThan(8);
    for (const a of answers) {
      expect(JSON.stringify({ ...a, kept_say: undefined })).not.toMatch(/Saved|Got it/);
      if (!a.message && !a.focus && !a.next) expect(a.kept?.facts.length || a.kept?.plan).toBeTruthy();
    }
  });
});
