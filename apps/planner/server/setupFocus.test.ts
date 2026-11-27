// The focus the Butler reads each setup turn (setupFocus.ts), from checklists made here: pure.
import { describe, expect, it } from "bun:test";
import { connectRules, setupFocus, nextQuestions, HOW_TO_ASK, KNOWN_MAX } from "./setupFocus";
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
    expect(f.focus).toContain("call planner_plan {} in this same turn and send its message as it is");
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
    expect(f.focus).toContain("Call planner_plan {} now, in this turn, without asking first");
    expect(f.focus).toContain("send its message as it is");
  });

  it("the rest of the week and feedback: plain steps, no act_now", () => {
    const rest = setupFocus(status({ ready: true, stage: "feedback", step: { do: "plan_rest", from: "2026-12-01", days: 4 } }));
    expect(rest.focus).toContain(`planner_plan { from: "2026-12-01", days: 4 }`);
    expect(rest.act_now).toBeUndefined();
    expect(setupFocus(status({ ready: true, stage: "feedback", step: { do: "ask_feedback" } })).focus).toContain("planner_feedback { words, who }");
  });

  it("done: done, with how it goes from here", () => {
    const f = setupFocus(status({ ready: true, stage: "done", step: { do: "done" }, next: HOW_IT_WORKS_NEXT }));
    expect(f.done).toBe(true);
    expect(f.focus).toContain(HOW_IT_WORKS_NEXT);
  });

  it("grocery apps: naming only saves; one offer to connect, one yes goes at once; another person's ordering is theirs", () => {
    const ask = setupFocus(status({ ready: true, stage: "feedback", step: { do: "grocery_apps", shoppers: [] } })).focus;
    expect(ask).toContain("Naming them only saves them: pass the reply to planner_update { chat }, and start no sign-in from it.");
    expect(ask).toContain("offer to connect them");
    expect(ask).not.toContain("buys the groceries");
    const offer = setupFocus(status({ ready: true, stage: "feedback", step: { do: "connect_apps", apps: ["Zepto", "Swiggy Instamart"], shoppers: ["Ankita"] } })).focus;
    expect(offer).toContain("They order groceries on Zepto and Swiggy Instamart, not connected yet.");
    expect(offer).toContain("Offer once, in one short question");
    expect(offer).toContain("Never offer it again.");
    expect(offer).toContain(`planner_set_answered { ids: ["connectLater"] }; not now, the same with skipped: true`);
    expect(offer).toContain("On a yes, connect it at once, in this same turn, without asking again.");
    expect(offer).toContain("Ankita buys the groceries. If someone other than the person you are talking to orders, offer to connect it with that person, in their own chat.");
    expect(offer).toContain("Never sign in this person's account for someone else's ordering.");
    expect(connectRules(["Ankita", "Shiva"])).toContain("Ankita and Shiva buy the groceries.");
    // While asking the setup's questions, an app they name is only saved.
    expect(setupFocus(status({ gaps: [gap("cook", "cooking", "Which meals?")], step: { do: "ask", ids: ["cook"] } })).focus).toContain("never start a sign-in during these questions");
  });

  it("nextQuestions keeps the first gap's topic only", () => {
    expect(nextQuestions([gap("a", "meals", "A?"), gap("b", "people", "B?"), gap("c", "meals", "C?")]).map((g) => g.id)).toEqual(["a", "c"]);
    expect(nextQuestions([])).toEqual([]);
  });
});
