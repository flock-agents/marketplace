// The same-day rule (owner, 11 Dec): a meal planned for today never takes a new dish that needs the night before (soak,
// ferment, marinate, set curd): code finds it and the revise fixes it, and the plan prompt says so when today is asked.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { NEXT_DAY_LINE, SAME_DAY_LINE } from "./plan";
import { setPrepHabit } from "./prepBook";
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

describe("the same-day rule (owner, 11 Dec: chole suggested at 5:30 pm for that night)", () => {
  it("today's meal planned with a dish that needs soaking is a finding for the revise, and the prompt says so; tomorrow's is not", async () => {
    let revised = 0;
    const model = fakeModel({
      plan: [answer((date, meal) => (meal === "Dinner" ? ["Phulka", "Chole"] : ["Steamed rice", "Rajma"]))],
      score: [PASS],
      revise: [(req: ModelRequest) => { revised++; return answer(() => ["Phulka", "Aloo gobi"])(req); }],
    });
    const k = await home(model, LOVE_HORN, days("2026-12-04", 7));
    await k.planner.cycle.topUp(TODAY, 2, { fromMinute: 19 * 60 });
    expect(String(model.calls[0].user)).toContain(SAME_DAY_LINE);
    expect(revised).toBe(1);
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    expect(askedIds(revise)).toEqual([{ date: TODAY, meal: "Dinner" }]);
    expect(String(revise.user)).toContain("Chole needs soaking the night before, and this meal is today");
    const dishesOn = (date: string, meal: string) => {
      const day = k.rows("slot_days").find((r: any) => r.date === date && r.slot === meal);
      return k.rows("slot_dishes").filter((d: any) => d.slot_day_id === day.id).map((d: any) => [d.dish, d.prep]);
    };
    expect(dishesOn(TODAY, "Dinner")).toEqual([["Phulka", null], ["Aloo gobi", null]]);
    // Tomorrow's chole and rajma stay: tonight is their night before, and their prep is kept for the 19:00 reminder.
    expect(dishesOn("2026-12-12", "Dinner")).toEqual([["Phulka", null], ["Chole", "soak_overnight"]]);
    expect(dishesOn("2026-12-12", "Lunch")).toEqual([["Steamed rice", null], ["Rajma", "soak_overnight"]]);
  });

  it("a dish the catalog does not know, tagged by the plan step, is held to the same rule", async () => {
    const model = fakeModel({
      plan: [answer(() => ["Phulka", "Ajji's kadale usli"], () => [{ dish: "Ajji's kadale usli", prep: "soak" }])],
      score: [PASS],
      revise: [answer(() => ["Phulka", "Aloo gobi"])],
    });
    const k = await home(model, LOVE_HORN, days("2026-12-04", 7));
    await k.planner.cycle.topUp(TODAY, 1, { fromMinute: 19 * 60 });
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    expect(String(revise.user)).toContain("Ajji's kadale usli needs soaking the night before");
  });

  it("a plan for days after today carries no same-day line and no finding", async () => {
    const model = fakeModel({ plan: [answer(() => ["Phulka", "Chole"])], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-04", 8));
    await k.planner.cycle.topUp("2026-12-12", 1);
    expect(String(model.calls[0].user)).not.toContain(SAME_DAY_LINE);
    expect(model.purposes()).toEqual(["plan", "score"]);
  });

  // Sprouts made at home take two nights (owner, 11 Dec): at a re-plan, tomorrow is too late as well, unless they buy sprouts
  // ready, when no evening is needed at all.
  it("sprouts made at home: a new sprouts dish for tomorrow is a finding too; bought ready, it stays", async () => {
    const sprouts = (date: string, meal: string) => (meal === "Lunch" ? ["Steamed rice", "Sprouts curry"] : ["Phulka", `Dinner sabzi of ${date}`]);
    const model = fakeModel({ plan: [answer(sprouts)], score: [PASS], revise: [answer(() => ["Steamed rice", "Toor dal"])] });
    const k = await home(model, LOVE_HORN, days("2026-12-04", 8));
    await k.planner.cycle.topUp("2026-12-12", 1);
    expect(String(model.calls[0].user)).toContain(NEXT_DAY_LINE);
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    expect(String(revise.user)).toContain("2026-12-12 Lunch: Sprouts curry needs two nights to sprout, and this meal is tomorrow");

    const bought = fakeModel({ plan: [answer(sprouts)], score: [PASS] });
    const b = await home(bought, LOVE_HORN, days("2026-12-04", 8));
    setPrepHabit(b.kit.db as never, { kind: "sprout", value: "buy", from: "interview", at: "2026-12-05T10:00:00Z" }, "test");
    await b.planner.cycle.topUp("2026-12-12", 1);
    expect(bought.purposes()).toEqual(["plan", "score"]);
    expect(b.rows("slot_dishes").map((d: any) => d.dish)).toContain("Sprouts curry");
  });

  it("a sprouts dish two days ahead needs no change: the evening after next is still there", async () => {
    const model = fakeModel({ plan: [answer((date, meal) => (meal === "Lunch" ? ["Steamed rice", "Sprouts curry"] : ["Phulka", "Aloo gobi"]))], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-04", 9));
    await k.planner.cycle.topUp("2026-12-13", 1);
    expect(model.purposes()).toEqual(["plan", "score"]);
  });
});
