// The focus the Butler reads each setup turn (setupFocus.ts), from checklists made here: pure.
import { describe, expect, it } from "bun:test";
import { connectRules, setupFocus, nextQuestions, HOW_TO_ASK, KNOWN_MAX, OPS_ROUTE, WAIT } from "./setupFocus";
import { FIRST_TASK, HOW_IT_WORKS_NEXT, type Gap, type SetupStatus } from "./setupStatus";

const gap = (id: string, topic: Gap["topic"], ask: string): Gap => ({ id, ask, why: "needed for the first plan", topic });
const status = (over: Partial<SetupStatus>): SetupStatus => ({ ready: false, stage: "asking", known: [], missing: [], coverage: [], gaps: [], first_task: FIRST_TASK, ...over });

describe("the focus", () => {
  it("asking: what is known for the Butler only, the next questions of one topic numbered, how to ask, when to plan", () => {
    const gaps = [gap("cook", "cooking", "Which meals does Lakshmi make?"), gap("otherDays", "cooking", "On her days off, who cooks?"), gap("differently", "people", "Does anyone eat differently?")];
    const f = setupFocus(status({ known: ["Breakfast: poha, idli"], gaps, step: { do: "ask", ids: gaps.map((g) => g.id) } }));
    expect(f.done).toBe(false);
    expect(f.act_now).toBeUndefined();
    expect(f.focus).toContain("Known so far (for you only, never read it back): Breakfast: poha, idli.");
    expect(f.focus).toContain("1. Which meals does Lakshmi make? (id cook)\n2. On her days off, who cooks? (id otherDays)");
    expect(f.focus).not.toContain("Does anyone eat differently?");
    expect(f.focus).toContain("one voice note");
    expect(f.focus).toContain(HOW_TO_ASK);
    expect(f.focus).toContain("You mentioned ..., anything to add?");
    expect(f.focus).toContain("\"ok\", \"next\" or \"?\" means go on");
    expect(f.focus).toContain("Never repeat back");
    // No gaps left: the status says what comes next (the confirms with "anything special?"), never a plan straight away.
    expect(f.focus).toContain("When planner_update answers with no gaps left, call planner_status in this same turn and do what its focus says.");
    expect(f.focus).not.toContain("no gaps left, call planner_plan");
    // An update's message is sent first, word for word, then the Butler goes on (A5).
    expect(f.focus).toContain("When planner_update or planner_feedback answers with a message, send that message first, word for word, then go on.");
  });

  it("a round that is one question is asked as that one question", () => {
    const gaps = [gap("familyBreakfast", "meals", "What did the family have for breakfast?"), gap("familyLunch", "meals", "What did the family have for lunch?")];
    const f = setupFocus(status({ gaps, step: { do: "ask", ids: ["familyBreakfast", "familyLunch"], ask: "What did the family have for breakfast and lunch over the past week? Tell me the dishes." } }));
    expect(f.focus).toContain("Ask next, as one question: What did the family have for breakfast and lunch over the past week? Tell me the dishes. (ids familyBreakfast, familyLunch)");
    expect(f.focus).not.toContain("1. What did the family have for breakfast?");
  });

  it("the confirms: these, in one message, nothing read back; an allergy, a health need or a fast needs their own clear answer", () => {
    const asks = [{ key: "allergy:Ishaan", text: "Do you cook everything without peanuts, or only Ishaan's food?", kind: "allergy" as const },
      { key: "box:Agastya", text: "Does Agastya carry a box to school, and what goes in it?", kind: "box" as const }];
    const f = setupFocus(status({ step: { do: "confirm", asks } }));
    expect(f.done).toBe(false);
    expect(f.focus).toContain("nothing said or saved read back");
    expect(f.focus).toContain("Ask these in one message:\n1. Do you cook everything without peanuts, or only Ishaan's food?\n2. Does Agastya carry a box to school, and what goes in it?");
    expect(f.focus).toContain("their own clear answer");
    expect(f.focus).toContain("planner_update { chat }");
    expect(f.focus).toContain("Never ask them again");
    expect(setupFocus(status({ step: { do: "confirm", asks: [asks[1]] } })).focus).toContain("Ask this in one message: Does Agastya carry a box to school, and what goes in it?");
  });

  it("one question is asked as it is, not numbered; nothing saved says so", () => {
    const f = setupFocus(status({ gaps: [gap("differently", "people", "Does anyone eat differently?")], step: { do: "ask", ids: ["differently"] } }));
    expect(f.focus).toContain("Ask next: Does anyone eat differently? (id differently)");
    expect(f.focus).not.toContain("1. ");
    expect(f.focus).toContain("Nothing is saved yet.");
  });

  it("the known lines are capped", () => {
    const known = Array.from({ length: KNOWN_MAX + 3 }, (_, i) => `line ${i}`);
    const f = setupFocus(status({ known, step: { do: "ask", ids: [] }, gaps: [] }));
    expect(f.focus).toContain(`line ${KNOWN_MAX - 1}.`);
    expect(f.focus).not.toContain(`line ${KNOWN_MAX}`);
  });

  it("the first plan ready: act now, plan in this turn, its message as it is", () => {
    const f = setupFocus(status({ ready: true, stage: "first_task", step: { do: "first_plan", from: "2026-11-28", days: 3 } }));
    expect(f).toMatchObject({ done: false, act_now: true });
    expect(f.focus).toContain("This is an action, not a question: call planner_plan {} (or POST /api/apps/planner/ops/plan with {} as the body) now, in this turn, without asking first");
    expect(f.focus).toContain("send its message as it is");
    expect(f.focus).toContain("Never say the plan is made or setup is done until it answers with the plan.");
    expect(f.focus).toContain("If it fails, tell them the plan is coming shortly.");
  });

  it("every focus names the route behind each planner_ tool", () => {
    expect(OPS_ROUTE).toContain("planner_X tool is the Meal Planner's operation X");
    expect(OPS_ROUTE).toContain("POST /api/apps/planner/ops/X");
    for (const step of [{ do: "ask" as const, ids: [] }, { do: "wait" as const }, { do: "done" as const }])
      expect(setupFocus(status({ step })).focus).toContain(OPS_ROUTE);
    const pending = setupFocus(status({ stage: "feedback", step: { do: "ask_feedback", pending: { from: "2026-12-01", to: "2026-12-03", shown: false } } })).focus;
    expect(pending).toContain("planner_plan {} (or POST /api/apps/planner/ops/plan with {} as the body)");
  });

  it("waiting for their reply: setup not finished, never said to be done", () => {
    for (const s of [status({ step: { do: "wait" } }), status({})]) {
      const f = setupFocus(s);
      expect(f.done).toBe(false);
      expect(f.focus).toContain(WAIT);
      expect(f.focus).toContain("setup is not finished");
      expect(f.focus).not.toContain("Nothing to ask now");
    }
  });

  it("the rest of the week and feedback: plain steps, no act_now", () => {
    const rest = setupFocus(status({ ready: true, stage: "feedback", step: { do: "plan_rest", from: "2026-12-01", days: 4 } }));
    expect(rest.focus).toContain(`planner_plan { from: "2026-12-01", days: 4 } (or POST /api/apps/planner/ops/plan with { from: "2026-12-01", days: 4 } as the body)`);
    expect(rest.act_now).toBeUndefined();
    expect(setupFocus(status({ ready: true, stage: "feedback", step: { do: "ask_feedback" } })).focus).toContain("planner_feedback { words, who }");
  });

  it("done: done, with how it goes from here", () => {
    const f = setupFocus(status({ ready: true, stage: "done", step: { do: "done" }, next: HOW_IT_WORKS_NEXT }));
    expect(f.done).toBe(true);
    expect(f.focus).toContain(HOW_IT_WORKS_NEXT);
  });

  it("grocery apps: naming only saves; one offer to connect, a yes connects at once in this chat; never who orders the groceries", () => {
    const ask = setupFocus(status({ ready: true, stage: "feedback", step: { do: "grocery_apps" } })).focus;
    expect(ask).toContain("Naming them only saves them: pass the reply to planner_update { chat }, and start no sign-in from it.");
    expect(ask).toContain("offer to connect them");
    const offer = setupFocus(status({ ready: true, stage: "feedback", step: { do: "connect_apps", apps: ["Zepto", "Swiggy Instamart"] } })).focus;
    expect(offer).toContain("They order groceries on Zepto and Swiggy Instamart, not connected yet.");
    expect(offer).toContain("Offer once, in one short question");
    expect(offer).toContain("Never offer it again.");
    expect(offer).toContain(`planner_set_answered { ids: ["connectLater"] }; not now, the same with skipped: true`);
    expect(offer).toContain("On a yes, connect it at once, here in this chat with the person you are talking to, in this same turn, without asking again.");
    expect(offer).toContain("They may ignore the offer: then go on.");
    expect(offer).toContain("Never ask who orders the groceries.");
    // The staging run (29 Nov): "Ankita buys the groceries ... in their own chat" sent the yes to Ankita's chat and dropped it.
    for (const text of [ask, offer, connectRules()]) for (const gone of ["buys the groceries", "their own chat", "someone else's ordering"]) expect(text).not.toContain(gone);
    // While asking the setup's questions, an app they name is only saved.
    expect(setupFocus(status({ gaps: [gap("cook", "cooking", "Which meals?")], step: { do: "ask", ids: ["cook"] } })).focus).toContain("never start a sign-in during these questions");
  });

  it("nextQuestions keeps the first gap's topic only", () => {
    expect(nextQuestions([gap("a", "meals", "A?"), gap("b", "people", "B?"), gap("c", "meals", "C?")]).map((g) => g.id)).toEqual(["a", "c"]);
    expect(nextQuestions([])).toEqual([]);
  });
});
