// The interview always completes (owner, 7 Dec, prod run Ekta): a plan asked for before the setup questions are done is a quick
// answer that offers to go on with them, never the first plan; a yes goes on, a no pauses them until the next plan asked for;
// once every question is asked the first plan is the whole week.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { offerAnswer } from "./cycle";
import { emptySetup } from "./householdStore";
import { SETUP_OFFER } from "./setup";
import type { ModelRequest } from "../model";

const NOW = () => new Date("2026-12-07T10:00:00"); // Monday: the first plan day is Tuesday the 8th
const ALL = ["whoCooks", "cook", "cookTime", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently"];
/** Every asked meal planned as poha. */
const asked = (req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
const read = (extra: object = {}) => ({ touches: [], answered: [], saved: [], plan_ok: false, ...extra });

async function home(model: ReturnType<typeof fakeModel>, answered: string[] = []) {
  const k = await boot({ model, now: NOW });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: { ...s.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } }, setup: { ...s.setup, answered } }, "test");
  return k;
}
const setup = (k: Awaited<ReturnType<typeof boot>>) => k.planner.week.households.load().setup;
const targets = (model: ReturnType<typeof fakeModel>) => [...model.calls.find((c) => c.purpose === "plan")!.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|/gm)].map((m) => m[1]);

describe("a plan asked for during the setup questions", () => {
  it("plans what they asked, is not the first plan, and ends with the offer to go on; the status waits for their answer", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Today: light poha.", question: "Anything else today?" }] });
    const k = await home(model);
    const r = await k.op("plan", { from: "2026-12-07", days: 1 });
    expect(r.ok).toBe(true);
    expect(targets(model)).toEqual(["2026-12-07"]);
    expect(r.message.endsWith(SETUP_OFFER)).toBe(true);
    expect(r.message).not.toContain("Anything else today?");
    expect(setup(k).firstPlan ?? null).toBeNull();
    expect(setup(k).offer).toBeTruthy();
    const status = await k.op("status", {});
    expect(status.done).toBe(false);
    expect(status.focus).toContain("asks whether to go on with the setup questions");
  });

  it("a yes goes on with the next question; feedback on the quick plan is not the first plan's", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Today: poha.", question: "" }], read: [read({ setup_continue: true })] });
    const k = await home(model);
    await k.op("plan", { from: "2026-12-07", days: 1 });
    const r = await k.op("tell", { lines: [{ text: "yes go on", who: "Ekta" }] });
    expect(setup(k).offer ?? null).toBeNull();
    expect(setup(k).paused).toBe(false);
    expect(setup(k).feedbackAt ?? null).toBeNull();
    expect(r.focus).toContain("(id whoCooks)");
  });

  it("a no pauses the questions; the next plan asked for offers them again", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Poha.", question: "" }], read: [read({ setup_continue: false })] });
    const k = await home(model);
    await k.op("plan", { from: "2026-12-07", days: 1 });
    const r = await k.op("tell", { lines: [{ text: "not now", who: "Ekta" }] });
    expect(setup(k).paused).toBe(true);
    expect(r.focus).toContain("The setup questions are paused");
    expect(r.focus).not.toContain("(id whoCooks)");
    const again = await k.op("plan", { from: "2026-12-08", days: 1 });
    expect(again.message.endsWith(SETUP_OFFER)).toBe(true);
    expect(setup(k).paused).toBe(false);
    expect(setup(k).offer).toBeTruthy();
    expect(setup(k).firstPlan ?? null).toBeNull();
  });

  it("days asked for through tell during the questions: the same quick answer and offer, never the first plan", async () => {
    const model = fakeModel({ read: [read({ plan_range: { from: "2026-12-07", to: "2026-12-07" } })], plan: [asked], score: [allPass([])], reply: [{ message: "Today: light khichdi.", question: "Shall I add a sweet?" }] });
    const k = await home(model);
    const r = await k.op("tell", { lines: [{ text: "Tell me what should we make today. Keep it light", who: "Ekta" }] });
    expect(r.message.endsWith(SETUP_OFFER)).toBe(true);
    expect(r.message).not.toContain("Shall I add a sweet?");
    expect(setup(k).firstPlan ?? null).toBeNull();
    expect(setup(k).offer).toBeTruthy();
  });

  it("the focus while asking says planning never ends the setup", async () => {
    const k = await home(fakeModel({}));
    expect((await k.op("status", {})).focus).toContain("planning never takes their place");
  });
});

describe("the first plan once every question is asked", () => {
  it("is the whole week from the first plan day, also when only today was asked for, and is kept as the first plan", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Your week.", question: "" }] });
    const k = await home(model, ALL);
    const r = await k.op("plan", { from: "2026-12-07", days: 1 });
    expect(r.ok).toBe(true);
    expect(targets(model)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(r.message).not.toContain(SETUP_OFFER);
    expect(setup(k).firstPlan).toEqual({ from: "2026-12-07", to: "2026-12-14" });
  });

  it("plan {} plans 7 days from tomorrow, keeping a quick plan's day as it is", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Your week.", question: "" }] });
    const k = await home(model, ALL);
    k.planner.week.plans.save([{ date: "2026-12-08", meal: "Dinner", status: "cook", dishes: ["Khichdi"], plates: [{ who: "household", dishes: ["Khichdi"] }] }], "app");
    await k.op("plan", {});
    expect(targets(model)).toEqual(["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(setup(k).firstPlan).toEqual({ from: "2026-12-08", to: "2026-12-14" });
    expect(k.planner.week.plans.list("2026-12-08", "2026-12-08")[0].dishes).toEqual(["Khichdi"]);
  });
});

describe("offerAnswer", () => {
  const offered = { ...emptySetup(), offer: new Date(2_000_000_000_000).toISOString() };
  const none = { setupContinue: null, answered: [] as string[] };
  it("a line said before the offer never answers it", () => {
    expect(offerAnswer(offered, [{ id: "1999999999000-a", who: "Ekta", text: "what should we make today" }], none)).toEqual({ offer: offered.offer, paused: false });
  });
  it("a reply after it that is not a yes pauses; an answer to a setup question goes on", () => {
    expect(offerAnswer(offered, [{ id: "2000000001000-a", who: "Ekta", text: "thanks" }], none)).toEqual({ offer: null, paused: true });
    expect(offerAnswer(offered, [{ id: "2000000001000-a", who: "Ekta", text: "she makes lunch and dinner" }], { setupContinue: null, answered: ["cook"] })).toEqual({ offer: null, paused: false });
  });
  it("the Butler's own lines never answer it", () => {
    expect(offerAnswer(offered, [{ who: "Assistant", text: "Here is today" }], none).offer).toBe(offered.offer);
  });
});
