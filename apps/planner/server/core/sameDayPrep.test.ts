// The same-day rule (owner, 11 Dec): a meal planned for today never takes a new dish that needs the night before (soak,
// ferment, marinate, set curd). Guidance only (owner, 11 Dec): the plan prompt says it, and the reply says why when they asked for one.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { NEXT_DAY_LINE, PLAN_SYSTEM, SAME_DAY_LINE } from "./plan";
import { REPLY_SYSTEM } from "./reply";
import { addDays } from "../dates";
import type { ModelRequest } from "../model";

/** Fri 11 Dec 2026, 15:00 in India (the household's clock), whatever the server's zone. */
const FRI_3PM = new Date("2026-12-11T09:30:00Z");
const TODAY = "2026-12-11";

const HOUSEHOLD = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
    { id: "asha", kind: "person", name: "Asha", parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] }],
  routine: { meals: [{ name: "Lunch", usual: "rice, dal, sabzi", time: "13:00" }, { name: "Dinner", usual: "roti, sabzi", time: "20:00" }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};

/** The meal ids a plan or revise prompt asks for ("- 2026-12-11|Dinner"). */
const askedIds = (req: ModelRequest): { date: string; meal: string }[] => {
  const user = String(req.user ?? "");
  const part = user.split(/Meals to (?:plan|fix):/)[1]?.split(/\n\n/)[0] ?? "";
  return [...part.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(\w[\w ]*)$/gm)].map((m) => ({ date: m[1], meal: m[2] }));
};
/** A plan answer for every meal asked: `dish(date, meal)`'s dishes on everyone's plate. */
const answer = (dish: (date: string, meal: string) => string[], prep?: (date: string, meal: string) => { dish: string; prep: string }[]) => (req: ModelRequest) => ({
  meals: askedIds(req).map(({ date, meal }) => ({ id: `${date}|${meal}`, status: "cook", dishes: dish(date, meal), plates: [{ who: "household", dishes: dish(date, meal) }],
    ...(prep ? { prep_ahead: prep(date, meal) } : {}) })),
  new_to_family: [],
});
const PASS = { meals: [], sessions: [], variety: { score: 8, ok: true, why: "varied", meals: [] }, needs: [] };
const everyday = (date: string, meal: string) => (meal === "Lunch" ? ["Steamed rice", "Toor dal", `Sabzi of ${date}`] : ["Phulka", `Dinner sabzi of ${date}`]);

async function home(model: ReturnType<typeof fakeModel>, setup: object, savedDays: string[], now = FRI_3PM) {
  const k = await boot({ model, now: () => now });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSEHOLD as never, setup: { ...stored.setup, answered: ["apps"], ...setup } }, "test");
  k.planner.week.plans.save(savedDays.flatMap((date) => ["Lunch", "Dinner"].map((meal) => ({ date, meal, status: "cook" as const, dishes: ["Old dish"], plates: [{ who: "household", dishes: ["Old dish"] }] }))), "app");
  const dates = () => [...new Set(k.rows("slot_days").map((r: any) => r.date as string))].sort();
  const mealsOn = (date: string) => k.rows("slot_days").filter((r: any) => r.date === date).map((r: any) => r.slot).sort();
  return Object.assign(k, { dates, mealsOn });
}

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
/** The love-horn home: onboarded Thu 3 Dec, a first week of 4 to 10 Dec, answered. */
const LOVE_HORN = { firstPlan: { from: "2026-12-04", to: "2026-12-10" }, settledAt: "2026-12-04T10:00:00Z" };

describe("the same-day rule is guidance only (owner, 11 Dec: chole suggested at 5:30 pm for that night; no code check)", () => {
  it("a plan for today carries the same-day line, a plan for tomorrow the sprouts line; code never revises for it", async () => {
    const model = fakeModel({ plan: [answer((date, meal) => (meal === "Dinner" ? ["Phulka", "Chole"] : ["Steamed rice", "Sprouts curry"]))], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-04", 7));
    await k.planner.cycle.topUp(TODAY, 2, { fromMinute: 19 * 60 });
    expect(String(model.calls[0].user)).toContain(SAME_DAY_LINE);
    expect(String(model.calls[0].user)).toContain(NEXT_DAY_LINE);
    expect(model.purposes()).toEqual(["plan", "score"]);
    const dishesOn = (date: string, meal: string) => {
      const day = k.rows("slot_days").find((r: any) => r.date === date && r.slot === meal);
      return k.rows("slot_dishes").filter((d: any) => d.slot_day_id === day.id).map((d: any) => d.dish);
    };
    expect(dishesOn(TODAY, "Dinner")).toEqual(["Phulka", "Chole"]);
    expect(SAME_DAY_LINE).toContain("say it is soaked already, canned or bought ready, plan it as asked");
  });

  it("a plan for days after tomorrow carries neither line", async () => {
    const model = fakeModel({ plan: [answer(() => ["Phulka", "Chole"])], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-04", 9));
    await k.planner.cycle.topUp("2026-12-13", 1);
    expect(String(model.calls[0].user)).not.toContain(SAME_DAY_LINE);
    expect(String(model.calls[0].user)).not.toContain(NEXT_DAY_LINE);
  });

  it("the reply says why a dish asked for tonight is not there and offers the next day; the variety rule covers lunch then dinner", () => {
    expect(REPLY_SYSTEM).toContain('message "Rajma needs soaking overnight, so not tonight."');
    expect(REPLY_SYSTEM).toContain('question "Put it\non tomorrow\'s dinner instead?"'.replace("\\n", "\n"));
    expect(PLAN_SYSTEM).toContain("rajma at Saturday lunch and again at Sunday dinner is two days\n  running");
  });
});
