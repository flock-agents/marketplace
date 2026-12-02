// The replay script runs end to end on a fake model: every family line goes to the planner, the first plan is made when the
// status says so, and the report names a category saved as a dish.
import { describe, expect, it } from "bun:test";
import type { ModelRequest } from "../server/model";
import type { CallRow } from "../evals/lib/model";
import { fakeModel } from "../server/core/fakeModel.fixture";
import { QUESTIONS } from "../server/setupQuestions";
import { replay } from "./replay-v5";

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
    expect(report).toMatch(/Categories saved as dishes: 2026-12-02 Breakfast: Dal \(which dal\?\)/);
    expect(report).not.toMatch(/Categories saved as dishes:.*Chapati/);
    expect(fake.calls.filter((c) => c.purpose === "judge")).toHaveLength(1);
    expect(report).toContain("Internal words in messages: none");
  });
});
