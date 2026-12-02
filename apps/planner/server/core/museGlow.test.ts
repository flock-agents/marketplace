// The Muse Glow run's live-run fixes (docs/2026-12-02-v5-live-run-fixes.md), each held with fake answers shaped like that run's.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const dinner = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", "Aloo methi"], plates: [{ who: "household", dishes: ["Phulka", "Aloo methi"] }] });

describe("a stored quote alone is not a change", () => {
  it("said-only lines run no plan", async () => {
    const words = "Can we setup the school reminders";
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], tree: { upsert: [{ id: "household", kind: "household", name: "Household", parent: null, said: [{ quote: words, by: "Shiva" }] }] } }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-12-04", to: "2026-12-06" } } }, "test");
    k.planner.week.plans.save(["2026-12-04", "2026-12-05", "2026-12-06"].map(dinner), "app");
    const r = await k.op("tell", { lines: [{ text: words, who: "Shiva" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect(r.message ?? null).toBeNull();
    const h = k.planner.week.households.load().household;
    expect(h.tree.find((n) => n.id === "household")!.said.map((s) => s.quote)).toContain(words);
  });
});
