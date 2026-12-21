// The replay script runs end to end on a fake model: every family line goes to the planner, the first plan is made when the
// status says so, and the report names a category saved as a dish.
import { describe, expect, it } from "bun:test";
import type { ModelRequest } from "../server/model";
import type { CallRow } from "../evals/lib/model";
import { fakeModel } from "../server/core/fakeModel.fixture";
import { QUESTIONS } from "../server/setupQuestions";
import { hardShapeBreaks, replay } from "./replay-v5";
import type { Household, PlannedMeal } from "../server/core/types";

/** The meals a plan call was asked for, from its prompt. */
const asked = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => ({ date: m[1], meal: m[2] }));

describe("replay-v5", () => {
  it("replays a conversation and reports a category saved as a dish", async () => {
    const plan = (req: ModelRequest) => ({ meals: asked(req).map((t) => ({ ...t, status: "cook", dishes: ["Chapati", "Dal"], plates: [{ who: "household", dishes: ["Chapati", "Dal"] }] })) });
    const fake = fakeModel({
      read: [{ answered: QUESTIONS.map((q) => q.id), touches: [], saved: ["noted"] }],
      plan: [plan], revise: [plan],
      score: [{ meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] }],
      reply: [{ message: "Here's a start.", question: "" }],
      judge: [{ categories: [{ name: "Dal", why: "which dal?" }] }],
    });
    const rows: CallRow[] = [];
    const model = async (req: ModelRequest) => { const r = await fake(req); rows.push({ purpose: req.purpose ?? "", tier: req.tier, ms: 0, ok: r.ok, attempts: 1, out: 0, think: 0, cost: 0 }); return r; };
    const report = await replay("shiva-exp25", { model, rows, now: new Date("2026-12-01T10:00:00"), label: "fake" });
    expect(report).toContain("# shiva-exp25 on fake");
    expect(report).toContain("plan (");
    expect(report).toContain("tell (");
    // 5.6.1-beta.6: the shorter setup reaches the first plan by 10:00, so it starts with today's dinner (2026-12-01).
    expect(report).toMatch(/Categories saved as dishes: 2026-12-01 Dinner: Dal \(which dal\?\); 2026-12-02 Breakfast: Dal \(which dal\?\)/);
    expect(report).not.toMatch(/Categories saved as dishes:.*Chapati/);
    expect(fake.calls.filter((c) => c.purpose === "judge")).toHaveLength(1);
    expect(report).toContain("Internal words in the facts: none");
  });

  const wrap = (fake: ReturnType<typeof fakeModel>, rows: CallRow[]) => async (req: ModelRequest) => {
    const r = await fake(req); rows.push({ purpose: req.purpose ?? "", tier: req.tier, ms: 0, ok: r.ok, attempts: 1, out: 0, think: 0, cost: 0 }); return r; };

  // 5.6.1-beta.6: no setup question is asked more than twice (setup.ts MAX_ASKS), so a read that answers nothing no longer keeps
  // the conversation from its first plan: the plan is made in it (step 6), and the broken shapes are counted on that plan.
  // Only an asked question counts: its Butler asks them all in its own words, which the read says (`asked`).
  it("a read that answers nothing still reaches the first plan (two asks at most), and counts the broken shapes on it", async () => {
    const plan = (req: ModelRequest) => ({ meals: asked(req).map((t) => ({ ...t, status: "cook", dishes: ["Egg curry", "Rice"], plates: [{ who: "household", dishes: ["Egg curry", "Rice"] }] })) });
    const fake = fakeModel({ read: [{ asked: ["familyBreakfast", "familyLunch", "familyDinner", "special"], answered: [], touches: [], saved: ["noted"] }], plan: [plan], revise: [plan], judge: [{ categories: [] }],
      score: [{ meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] }], reply: [{ message: "Here's a start.", question: "" }] });
    const rows: CallRow[] = [];
    const report = await replay("owner-exp25", { model: wrap(fake, rows), rows, now: new Date("2026-12-01T10:00:00"), label: "fake",
      inspect: async (k) => {
        const stored = k.planner.week.households.load();
        const said = { quote: "", by: null, on: null };
        k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: stored.household.tree.map((n) => n.id === "household"
          ? { ...n, needs: [...n.needs, { id: "no-egg", text: "never egg", meals: [], hard: true, said, shape: { exclude: [{ group: "egg" }] } }] } : n) } } as never, "app");
      } });
    expect(report).toContain("(the status says the first plan is ready)");
    expect(report).not.toContain("no plan yet at the end");
    expect(report).not.toContain("no plan made");
    expect(report).toMatch(/hard shapes broken on plates: [1-9]/);
  });

  it("says no plan was made, never a zero, when the conversation cannot plan", async () => {
    const fake = fakeModel({ read: [{ answered: [], touches: [], saved: ["noted"] }] });
    const rows: CallRow[] = [];
    const report = await replay("owner-exp25", { model: wrap(fake, rows), rows, now: new Date("2026-12-01T10:00:00"), label: "fake" });
    expect(report).toMatch(/^no plan made: .+/m);
    expect(report).not.toContain("hard shapes broken on plates: 0");
  });
});

describe("hardShapeBreaks", () => {
  const said = { quote: "", by: null, on: null };
  const home = (shape: object | undefined): Household => ({ routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] }, weights: {} as never, bars: {} as never,
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
      { id: "grandpa", kind: "person", name: "Grandpa", parent: "household", about: [], presence: { usuallyHome: true }, said: [],
        needs: [{ id: "n1", text: "never egg", meals: [], hard: true, said, ...(shape ? { shape } : {}) }] }] } as never);
  const meal = (dishes: string[]): PlannedMeal => ({ date: "2026-12-14", meal: "Lunch", status: "cook", dishes, plates: [{ who: "grandpa", dishes }] }) as never;
  it("counts a plate that breaks a code-checked shape, and lists it", () => {
    const b = hardShapeBreaks([meal(["Egg curry", "Rice"])], home({ exclude: [{ group: "egg" }] }));
    expect(b).toHaveLength(1);
    expect(b[0].need).toBe("n1");
  });
  it("counts nothing for a plate that keeps the shape, or a need without one", () => {
    expect(hardShapeBreaks([meal(["Dal", "Rice"])], home({ exclude: [{ group: "egg" }] }))).toHaveLength(0);
    expect(hardShapeBreaks([meal(["Egg curry"])], home(undefined))).toHaveLength(0);
  });
});
