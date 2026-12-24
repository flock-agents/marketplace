// Meals not planned and who eats at home, on dates (owner, 24 Dec: "just a flag on the meal"; the reason is only a reason; whether
// to plan again is the Butler's to decide). No model call by either operation, and every later plan keeps to what was said.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal, TreeNode } from "./types";
import { without } from "./mealDays";
import { planUse } from "../items";
import { plannedPrep } from "./prepBook";

const NOW = () => new Date("2026-12-01T10:00:00"); // a Tuesday
const person = (id: string, name: string, needs: unknown[] = []): TreeNode => ({ id, kind: "person", name, parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs } as never);
const HOUSEHOLD = () => ({
  tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }, person("riya", "Riya"), person("dev", "Dev"),
    person("aarav", "Aarav", [{ id: "n1", text: "no peanuts", meals: [], hard: true, shape: { exclude: [{ dish: "peanut" }] }, said: { quote: "allergic to peanuts" } }])],
  routine: { meals: [{ name: "Lunch box", for: ["aarav"], weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"] }, { name: "Lunch" }, { name: "Dinner" }],
    where: [{ who: "aarav", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "out" }], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
});
const cook = (date: string, meal: string, who: string[], dishes: string[]): PlannedMeal => ({ date, meal, status: "cook", dishes, plates: who.map((w) => ({ who: w, dishes })) });
const BOTH = ["riya", "dev"], ALL = [...BOTH, "aarav"];
const PLAN = ["2026-12-02", "2026-12-03", "2026-12-04"].flatMap((d) => [cook(d, "Lunch box", ["aarav"], ["Paratha"]),
  cook(d, "Lunch", BOTH, d === "2026-12-03" ? ["Chapati", "Peanut chutney"] : ["Chapati", "Rajma"]), cook(d, "Dinner", ALL, ["Phulka", "Lauki sabzi"])]);
/** The plan's answer: every meal asked, cooked for whoever is at it. */
const answer = (req: { user?: unknown }) => ({ meals: [...String(req.user).split(/Meals to (?:plan|fix):/)[1]!.split(/\n\n/)[0]!.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(\w[\w ]*)$/gm)]
  .map((m) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Khichdi"], plates: [{ who: "household", dishes: ["Khichdi"] }] })), new_to_family: [] });

async function home(model = fakeModel({})) {
  const k = await boot({ model, now: NOW });
  const w = k.planner.week, stored = w.households.load();
  w.households.save({ ...stored, household: HOUSEHOLD() as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, grocery: { askedAt: "2026-11-25T05:00:00.000Z" } } as never }, "test");
  w.plans.save(PLAN, "app");
  const at = (date: string, meal: string) => w.plans.list(date, date).find((m) => m.meal === meal);
  const page = async (monday: string, date: string, slot: string) => ((await k.owner("GET", `/api/weeks/${monday}`)).body as any).days.find((d: any) => d.date === date).meals.find((m: any) => m.slot === slot);
  return Object.assign(k, { model, at, page });
}

describe("skip_meals", () => {
  it("a planned meal: its dishes off the plan, shopping and prep, with the reason; undo brings the same dishes back; no model call", async () => {
    const k = await home();
    await k.owner("POST", "/api/slot-days", { date: "2026-12-02", slot: "Lunch", dishes: [{ dish: "Chapati" }, { dish: "Rajma", ingredients: [{ item: "rajma", amount: 200, unit: "g" }] }] });
    const uses = () => { const it = { item: "rajma", unit: null } as never; return planUse(k.kit.db, it, "2026-12-01", []).length; };
    const before = k.at("2026-12-02", "Lunch")!;
    const prep = plannedPrep(k.kit.db, "2026-12-02", "2026-12-02").filter((p) => p.slot === "Lunch").length;
    expect([uses(), prep > 0]).toEqual([1, true]);
    const r = await k.op("skip_meals", { from: "2026-12-02", meals: ["lunch"], reason: "Dev's birthday" });
    expect(r).toMatchObject({ ok: true, taken_off: [{ date: "2026-12-02", day: "Wednesday", meal: "Lunch", dishes: "Chapati, Rajma" }] });
    expect(k.at("2026-12-02", "Lunch")).toMatchObject({ status: "skip", dishes: [], plates: [], note: "Dev's birthday" });
    expect([uses(), plannedPrep(k.kit.db, "2026-12-02", "2026-12-02").filter((p) => p.slot === "Lunch").length]).toEqual([0, 0]);
    expect(await k.page("2026-11-30", "2026-12-02", "Lunch")).toMatchObject({ skip: "skipped", note: "Dev's birthday", dishes: [] });
    expect(k.at("2026-12-02", "Dinner")!.dishes).toEqual(["Phulka", "Lauki sabzi"]);
    const back = await k.op("skip_meals", { from: "2026-12-02", meals: ["Lunch"], undo: true });
    expect(back.back).toEqual([{ date: "2026-12-02", day: "Wednesday", meal: "Lunch", dishes: "Chapati, Rajma" }]);
    expect(k.at("2026-12-02", "Lunch")).toMatchObject({ status: "cook", dishes: before.dishes, plates: before.plates, note: null });
    expect(uses()).toBe(1);
    expect(k.model.calls).toEqual([]);
  });

  it("a day not planned yet: only that meal is left out, the rest of the day is still planned, and the page shows it before any plan", async () => {
    const k = await home(fakeModel({ plan: [answer] }));
    expect((await k.op("skip_meals", { from: "2026-12-05", meals: ["Lunch"], reason: "wedding" })).ok).toBe(true);
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-05")).toEqual([]);
    expect(await k.page("2026-11-30", "2026-12-05", "Lunch")).toMatchObject({ skip: "skipped", note: "Wedding", dishes: [] });
    expect(k.model.calls).toEqual([]);
    expect(await k.planner.cycle.topUp("2026-12-02", 4)).toMatchObject({ ok: true, filled: ["2026-12-05"] });
    expect(k.at("2026-12-05", "Lunch")).toMatchObject({ status: "skip", note: "wedding", dishes: [] });
    expect(k.at("2026-12-05", "Dinner")!.dishes).toEqual(["Khichdi"]);
    expect(k.model.calls[0]!.user).not.toContain("- 2026-12-05|Lunch\n");
  });

  it("a stretch past the planned days: planned ones off now, later ones when their day comes; redo the week keeps them off", async () => {
    const k = await home(fakeModel({ plan: [answer] }));
    const r = await k.op("skip_meals", { from: "2026-12-03", to: "2027-01-04", meals: ["Lunch box"], reason: "school holidays" });
    expect(r.taken_off.map((m: any) => m.date)).toEqual(["2026-12-03", "2026-12-04"]);
    expect(k.at("2026-12-02", "Lunch box")!.dishes).toEqual(["Paratha"]);
    await k.op("plan", { week_start: "2026-12-07" });
    for (const d of ["2026-12-07", "2026-12-11"]) expect(k.at(d, "Lunch box")).toMatchObject({ status: "skip", note: "school holidays" });
    await k.op("plan", { week_start: "2026-12-07", replan: true });
    expect(k.at("2026-12-07", "Lunch box")!.status).toBe("skip");
    expect(k.at("2026-12-07", "Lunch")!.dishes).toEqual(["Khichdi"]);
    expect(await k.page("2027-01-04", "2027-01-04", "Lunch box")).toMatchObject({ skip: "skipped" });
    expect(await k.page("2027-01-04", "2027-01-05", "Lunch box")).toBeUndefined();
  });

  it("every Friday from now on, one Friday back, then all of them back", async () => {
    const k = await home();
    await k.op("skip_meals", { from: "2026-12-01", weekdays: ["Fri"], meals: ["Dinner"], reason: "ordering in" });
    expect(k.at("2026-12-04", "Dinner")!.status).toBe("skip");
    const fri = async (d: string, monday: string) => (await k.page(monday, d, "Dinner"))?.skip ?? null;
    expect([await fri("2026-12-11", "2026-12-07"), await fri("2027-03-05", "2027-03-01")]).toEqual(["skipped", "skipped"]);
    await k.op("skip_meals", { from: "2026-12-11", meals: ["Dinner"], undo: true });
    expect([await fri("2026-12-11", "2026-12-07"), await fri("2026-12-18", "2026-12-14")]).toEqual([null, "skipped"]);
    await k.op("skip_meals", { from: "2026-12-01", weekdays: ["Fri"], meals: ["Dinner"], undo: true });
    expect([await fri("2026-12-18", "2026-12-14"), k.at("2026-12-04", "Dinner")!.dishes]).toEqual([null, ["Phulka", "Lauki sabzi"]]);
  });

  it("everyone away: every meal of those days; a day with nothing else to plan is saved with no plan call for it", async () => {
    const k = await home(fakeModel({ plan: [answer] }));
    await k.op("skip_meals", { from: "2026-12-04", to: "2026-12-06", reason: "travelling" });
    expect(k.planner.week.plans.list("2026-12-04", "2026-12-04").every((m) => m.status === "skip")).toBe(true);
    expect((await k.planner.cycle.topUp("2026-12-02", 5)).ok).toBe(true);
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-06").map((m) => m.status)).toEqual(["skip", "skip", "skip", "skip"]);
  });

  it("put back with nothing to bring back: said, and update_plan plans it; a meal asked for by update_plan is on again for later plans too", async () => {
    const k = await home(fakeModel({ plan: [answer] }));
    await k.op("skip_meals", { from: "2026-12-05", meals: ["Dinner"] });
    await k.planner.cycle.topUp("2026-12-02", 4);
    const r = await k.op("skip_meals", { from: "2026-12-05", meals: ["Dinner"], undo: true });
    expect(r.no_dishes).toEqual([{ date: "2026-12-05", day: "Saturday", meal: "Dinner" }]);
    await k.op("update_plan", { change: "plan dinner after all", meals: [{ date: "2026-12-05", meal: "Dinner" }] });
    expect(k.at("2026-12-05", "Dinner")!.dishes).toEqual(["Khichdi"]);
    await k.op("skip_meals", { from: "2026-12-04", meals: ["Dinner"] });
    await k.op("update_plan", { change: "khichdi on Friday night after all", meals: [{ date: "2026-12-04", meal: "Dinner" }] });
    expect(k.at("2026-12-04", "Dinner")).toMatchObject({ status: "cook", dishes: ["Khichdi"], note: null });
    expect(k.planner.week.households.load().household.routine.meals.find((m) => m.name === "Dinner")!.off).toBeUndefined();
  });

  it("the page's own mark is the same one: kept for a day not planned, and undone there", async () => {
    const k = await home();
    await k.owner("POST", "/api/slot-days", { date: "2026-12-09", slot: "Dinner", skip: "skipped", reason: "Vacation" });
    expect(k.planner.week.plans.list("2026-12-09", "2026-12-09")).toEqual([]);
    expect(await k.page("2026-12-07", "2026-12-09", "Dinner")).toMatchObject({ skip: "skipped", note: "Vacation" });
    await k.owner("POST", "/api/slot-days", { date: "2026-12-09", slot: "Dinner", skip: null });
    expect(await k.page("2026-12-07", "2026-12-09", "Dinner")).toBeUndefined();
  });

  // Owner, 24 Dec: the top-up looks for empty meals, not empty days.
  it("a dish added by hand to a day not planned yet: the rest of that day is planned, the dish stays", async () => {
    const k = await home(fakeModel({ plan: [answer, answer] }));
    await k.owner("POST", "/api/slot-days", { date: "2026-12-06", slot: "Lunch", dishes: [{ dish: "Biryani" }] });
    expect(await k.planner.cycle.topUp("2026-12-06", 1)).toMatchObject({ ok: true, filled: ["2026-12-06"] });
    expect([k.at("2026-12-06", "Lunch")!.dishes, k.at("2026-12-06", "Dinner")!.dishes]).toEqual([["Biryani"], ["Khichdi"]]);
    expect(await k.planner.cycle.topUp("2026-12-06", 1)).toMatchObject({ skipped: "nothing_missing" });
  });
  it("a meal off the plan with no note, and one emptied by hand, stay so", async () => {
    const k = await home();
    await k.owner("POST", "/api/slot-days", { date: "2026-12-02", slot: "Lunch", skip: "skipped" });
    await k.owner("POST", "/api/slot-days", { date: "2026-12-02", slot: "Dinner", dishes: [] });
    expect(await k.planner.cycle.topUp("2026-12-02", 3)).toMatchObject({ skipped: "nothing_missing" });
    expect([k.at("2026-12-02", "Lunch")!.status, k.at("2026-12-02", "Dinner")!.dishes, k.model.calls.length]).toEqual(["skip", [], 0]);
  });
  it("planned again on the page with no dishes behind it: planned at once, only that meal; with its dishes back, or on a day not planned yet, no plan call", async () => {
    const k = await home(fakeModel({ plan: [answer, answer, answer] }));
    const page = async (date: string, skip: string | null) => (await k.owner("POST", "/api/slot-days", { date, slot: "Dinner", skip })).body as any;
    await page("2026-12-05", "skipped");
    await k.planner.cycle.topUp("2026-12-05", 1);
    const calls = k.model.calls.length;
    expect(await page("2026-12-05", null)).toEqual({ ok: true, planning: true });
    await k.planner.cycle.idle();
    expect([k.at("2026-12-05", "Dinner")!.dishes, k.at("2026-12-05", "Lunch")!.dishes, k.model.calls.length > calls]).toEqual([["Khichdi"], ["Khichdi"], true]);
    const after = k.model.calls.length;
    for (const d of ["2026-12-03", "2026-12-20"]) { await page(d, "skipped"); expect(await page(d, null)).toEqual({ ok: true }); }
    await k.planner.cycle.idle();
    expect([k.at("2026-12-03", "Dinner")!.dishes, k.model.calls.length]).toEqual([["Phulka", "Lauki sabzi"], after]);
  });
  it("put back in chat, then nobody plans it: the next top-up fills it", async () => {
    const k = await home(fakeModel({ plan: [answer, answer] }));
    await k.op("skip_meals", { from: "2026-12-05", meals: ["Dinner"] });
    await k.planner.cycle.topUp("2026-12-05", 1);
    await k.op("skip_meals", { from: "2026-12-05", meals: ["Dinner"], undo: true });
    expect(k.at("2026-12-05", "Dinner")!.dishes).toEqual([]);
    await k.planner.cycle.topUp("2026-12-05", 1);
    expect(k.at("2026-12-05", "Dinner")!.dishes).toEqual(["Khichdi"]);
  });

  it("refused in plain words: a meal they don't have, past days, an unknown weekday", async () => {
    const k = await home(), err = async (p: object) => JSON.stringify(await k.op("skip_meals", p));
    expect(await err({ from: "2026-12-02", meals: ["Brunch"] })).toContain("Brunch is not one of the family's meals: Lunch box, Lunch, Dinner");
    expect(await err({ from: "2026-11-20", to: "2026-11-25" })).toContain("past");
    expect(await err({ from: "2026-12-02", to: "2026-12-01" })).toContain("before from");
    expect(await err({ from: "2026-12-02", weekdays: ["Someday"] })).toContain("not a weekday");
  });
});

describe("set_eating", () => {
  it("a child home for lunch gets the family's dishes, less what they can't have; nothing is planned again; later plans count them in", async () => {
    const k = await home(fakeModel({ plan: [answer] }));
    const r = await k.op("set_eating", { who: "Aarav", eating: true, from: "2026-12-02", to: "2026-12-08", meals: ["Lunch"] });
    expect(k.model.calls).toEqual([]);
    expect(r.meals.map((m: any) => m.date)).toEqual(["2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(r.cannot_have).toEqual([{ date: "2026-12-03", day: "Thursday", meal: "Lunch", dishes: "Peanut chutney", who: "Aarav" }]);
    expect(k.at("2026-12-02", "Lunch")!.dishes).toEqual(["Chapati", "Rajma"]);
    expect(k.at("2026-12-02", "Lunch")!.plates.find((p) => p.who === "aarav")!.dishes).toEqual(["Chapati", "Rajma"]);
    expect(k.at("2026-12-03", "Lunch")!.plates.find((p) => p.who === "aarav")!.dishes).toEqual(["Chapati"]);
    await k.op("plan", { week_start: "2026-12-07" });
    const who = (d: string) => k.at(d, "Lunch")!.plates.map((p) => p.who).sort();
    expect([who("2026-12-08"), who("2026-12-09")]).toEqual([["aarav", "dev", "riya"], ["dev", "riya"]]);
  });

  it("home for a meal with nothing cooked is said, for the Butler to plan", async () => {
    const k = await home();
    await k.op("skip_meals", { from: "2026-12-02", meals: ["Lunch"] });
    expect((await k.op("set_eating", { who: "aarav", eating: true, from: "2026-12-02", meals: ["Lunch"] })).no_dishes).toEqual([{ date: "2026-12-02", day: "Wednesday", meal: "Lunch" }]);
    // The meal back: their plate is there too.
    await k.op("skip_meals", { from: "2026-12-02", meals: ["Lunch"], undo: true });
    expect(k.at("2026-12-02", "Lunch")!.plates.map((p) => p.who)).toEqual(["riya", "dev", "aarav"]);
  });

  it("away while the others eat, and back on a day of it", async () => {
    const k = await home(fakeModel({ plan: [answer] }));
    await k.op("set_eating", { who: "Dev", eating: false, from: "2026-12-07", to: "2026-12-09" });
    await k.op("set_eating", { who: "Dev", eating: true, from: "2026-12-08", meals: ["Dinner"] });
    await k.op("plan", { week_start: "2026-12-07" });
    const at = (d: string, m: string) => k.at(d, m)!.plates.some((p) => p.who === "dev");
    expect([at("2026-12-07", "Dinner"), at("2026-12-08", "Dinner"), at("2026-12-08", "Lunch"), at("2026-12-10", "Lunch")]).toEqual([false, true, false, true]);
  });

  // Live, 24 Dec: get_plan never answered in a home whose household node was saved as its own parent, once someone was off a meal.
  it("get_plan answers with one person off a meal, in a home whose household is its own parent", async () => {
    const k = await home(), w = k.planner.week, stored = w.households.load();
    w.households.save({ ...stored, household: { ...stored.household, tree: stored.household.tree.map((n) => (n.kind === "household" ? { ...n, parent: "household" } : n)) } }, "test");
    const r = await k.op("get_plan", { from: "2026-12-02", days: 1 });
    expect(r.facts.meals.map((m: any) => m.meal).sort()).toEqual(["Dinner", "Lunch", "Lunch box"]);
  });

  it("everyone, or no one of the family, is refused with whom it can be", async () => {
    const k = await home();
    expect(JSON.stringify(await k.op("set_eating", { who: "family", eating: false, from: "2026-12-02" }))).toContain("Riya, Dev, Aarav");
  });

  it("dates taken out of a longer stretch leave the rest of it", () => {
    const s = [{ from: "2026-12-01", to: "2026-12-10" }];
    expect(without(s, "2026-12-04", "2026-12-05", [], ["Lunch", "Dinner"])).toEqual([{ from: "2026-12-01", to: "2026-12-03" }, { from: "2026-12-06", to: "2026-12-10" }]);
    expect(without(s, "2026-12-09", "2026-12-12", ["Lunch"], ["Lunch", "Dinner"])).toEqual([{ from: "2026-12-01", to: "2026-12-08" }, { from: "2026-12-09", to: "2026-12-10", meals: ["Dinner"] }]);
  });
});
