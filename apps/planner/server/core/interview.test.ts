// The interview always completes (owner, 7 Dec, prod run Jaya): a plan asked for before the setup questions are done is a quick
// answer that offers to go on with them, never the first plan; a yes goes on, a no pauses them until the next plan asked for;
// once every question is asked the first plan is the whole week.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel, tellAndUpdate } from "./fakeModel.fixture";
import { closeHandedOut, offerAnswer } from "./cycle";
import { emptySetup } from "./householdStore";
import { FIRST_PLAN_QUESTION, SETUP_OFFER_QUESTION } from "./setup";
import type { ModelRequest } from "../model";

const NOW = () => new Date("2026-12-07T10:00:00"); // Monday 10:00: the first plan starts with today's dinner (before 16:00)
const ALL = ["familyBreakfast", "familyLunch", "familyDinner", "special", "differently"];
/** Every asked meal planned as poha. */
const asked = (req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
const read = (extra: object = {}) => ({ touches: [], answered: [], saved: [], plan_ok: false, ...extra });

async function home(model: ReturnType<typeof fakeModel>, answered: string[] = []) {
  const k = await boot({ model, now: NOW });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: { ...s.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } }, setup: { ...s.setup, answered: ["apps", ...answered] } }, "test");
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
    expect(r.message).toBeUndefined();
    expect(r.facts.meals.map((m: any) => m.dishes)).toEqual(["Poha"]);
    expect(r.facts.open_questions).toEqual([SETUP_OFFER_QUESTION]);
    expect(r.confirm).toEqual([]);
    expect(setup(k).firstPlan ?? null).toBeNull();
    expect(setup(k).offer).toBeTruthy();
    const status = await k.op("status", {});
    expect(status.done).toBe(false);
    expect(status.focus).toContain("whether to go on with the few setup questions left as the one thing to find out");
  });

  it("a yes goes on with the next question; feedback on the quick plan is not the first plan's", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Today: poha.", question: "" }], read: [read({ setup_continue: true })] });
    const k = await home(model);
    await k.op("plan", { from: "2026-12-07", days: 1 });
    const r = await tellAndUpdate(k, { lines: [{ text: "yes go on", who: "Jaya" }] });
    expect(setup(k).offer ?? null).toBeNull();
    expect(setup(k).paused).toBe(false);
    expect(setup(k).feedbackAt ?? null).toBeNull();
    expect(r.focus).toContain("(ids familyBreakfast, familyLunch, familyDinner)");
  });

  it("a no pauses the questions; the next plan asked for offers them again", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Poha.", question: "" }], read: [read({ setup_continue: false })] });
    const k = await home(model);
    await k.op("plan", { from: "2026-12-07", days: 1 });
    const r = await tellAndUpdate(k, { lines: [{ text: "not now", who: "Jaya" }] });
    expect(setup(k).paused).toBe(true);
    expect(r.focus).toContain("The setup questions are paused");
    expect(r.focus).not.toContain("(id whoCooks)");
    const again = await k.op("plan", { from: "2026-12-08", days: 1 });
    expect(again.facts.open_questions).toEqual([SETUP_OFFER_QUESTION]);
    expect(setup(k).paused).toBe(false);
    expect(setup(k).offer).toBeTruthy();
    expect(setup(k).firstPlan ?? null).toBeNull();
  });

  it("a \"later\" to the question just asked skips it, even when the read says not to go on: the next question follows", async () => {
    const model = fakeModel({ read: [read({ setup_continue: false, skipped: ["whoCooks"] })] });
    const k = await home(model);
    const r = await k.op("tell", { lines: [{ text: "later", who: "Jaya" }] });
    expect(setup(k).paused).toBe(false);
    expect(r.focus).not.toContain("The setup questions are paused");
  });

  it("\"stop the questions, just help me with tonight\" pauses them", async () => {
    const model = fakeModel({ read: [read({ setup_stop: true })] });
    const k = await home(model);
    const r = await k.op("tell", { lines: [{ text: "stop the questions, just help me with tonight", who: "Jaya" }] });
    expect(setup(k).paused).toBe(true);
    expect(r.focus).toContain("The setup questions are paused");
  });

  it("days asked for through tell during the questions: the same quick answer and offer, never the first plan", async () => {
    const model = fakeModel({ read: [read({ plan_range: { from: "2026-12-07", to: "2026-12-07" } })], plan: [asked], score: [allPass([])], reply: [{ message: "Today: light khichdi.", question: "Shall I add a sweet?" }] });
    const k = await home(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "Tell me what should we make today. Keep it light", who: "Jaya" }] });
    expect(r.message).toBeUndefined();
    expect(r.facts.open_questions).toEqual([SETUP_OFFER_QUESTION]);
    expect(r.confirm).toEqual([]);
    expect(setup(k).firstPlan ?? null).toBeNull();
    expect(setup(k).offer).toBeTruthy();
  });

  it("the focus while asking says planning never ends the setup", async () => {
    const k = await home(fakeModel({}));
    expect((await k.op("status", {})).focus).toContain("planning never takes their place");
  });
});

describe("the first plan once every question is asked", () => {
  it("is 3 days from today's dinner (before 16:00), also when only today was asked for, and is kept as the first plan", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Your week.", question: "" }] });
    const k = await home(model, ALL);
    const r = await k.op("plan", { from: "2026-12-07", days: 1 });
    expect(r.ok).toBe(true);
    expect(targets(model)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
    // The plan as facts with the one thing to find out: no ready-made words, and no Week page link on the first plan (owner, 10
    // Dec): it goes with the rest of the week.
    expect(r.message).toBeUndefined();
    expect(r.facts.meals.map((m: any) => m.day)).toEqual(["Monday", "Tuesday", "Wednesday"]);
    expect(r.facts.open_questions).toEqual([FIRST_PLAN_QUESTION]);
    expect(r.facts.week_link).toBeUndefined();
    expect(setup(k).firstPlan).toMatchObject({ from: "2026-12-07", to: "2026-12-09" });
  });

  // Live run 11 Dec: "OK" right after the first plan was read with no plan before it (planOk false, the week never planned).
  it("the plan and what to find out are kept in the read's chat: a plain \"OK\" is read as the reply to it, however the agent worded it, and the week is planned", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], read: [read({ plan_ok: true })] });
    const k = await home(model, ALL);
    await k.op("plan", {});
    const r = await k.op("tell", { chat: [{ id: "b1", text: "Three dinners are ready, have a look and shout!", who: "Butler" }, { id: "ok1", text: "OK", who: "Jaya" }] });
    const seen = model.calls.find((c) => c.purpose === "read")!.user;
    expect(seen).toContain("Dinner: Poha");
    expect(seen).toContain(`to find out ${FIRST_PLAN_QUESTION.find_out}`);
    expect(seen).toContain("have a look and shout!");
    expect(setup(k).settledAt).toBeTruthy();
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-13")).toHaveLength(7);
    expect(r.facts.week_link).toMatch(/#\/week/);
    expect(r.facts.open_questions).toBeUndefined();
    expect(r.message).toBeUndefined();
  });

  it("a later day asked for widens the first plan", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Your week.", question: "" }] });
    const k = await home(model, ALL);
    await k.op("plan", { from: "2026-12-07", days: 7 });
    expect(targets(model)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(setup(k).firstPlan).toMatchObject({ from: "2026-12-07", to: "2026-12-13" });
  });

  it("plan {} plans 3 days from today's dinner, keeping a quick plan's day as it is", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Your week.", question: "" }] });
    const k = await home(model, ALL);
    k.planner.week.plans.save([{ date: "2026-12-08", meal: "Dinner", status: "cook", dishes: ["Khichdi"], plates: [{ who: "household", dishes: ["Khichdi"] }] }], "app");
    await k.op("plan", {});
    expect(targets(model)).toEqual(["2026-12-07", "2026-12-09"]);
    expect(setup(k).firstPlan).toMatchObject({ from: "2026-12-07", to: "2026-12-09" });
    expect(k.planner.week.plans.list("2026-12-08", "2026-12-08")[0].dishes).toEqual(["Khichdi"]);
  });
});

describe("offerAnswer", () => {
  const offered = { ...emptySetup(), offer: new Date(2_000_000_000_000).toISOString() };
  const none = { setupContinue: null, answered: [] as string[] };
  it("a line said before the offer never answers it", () => {
    expect(offerAnswer(offered, [{ id: "1999999999000-a", who: "Jaya", text: "what should we make today" }], none)).toEqual({ offer: offered.offer, paused: false });
  });
  it("a reply after it that is not a yes pauses; an answer to a setup question goes on", () => {
    expect(offerAnswer(offered, [{ id: "2000000001000-a", who: "Jaya", text: "thanks" }], none)).toEqual({ offer: null, paused: true });
    expect(offerAnswer(offered, [{ id: "2000000001000-a", who: "Jaya", text: "she makes lunch and dinner" }], { setupContinue: null, answered: ["cook"] })).toEqual({ offer: null, paused: false });
  });
  // Owner, 9 Dec (live replay run A): "later" skips only the question just asked; the questions pause only on an open offer
  // to go on, or when they explicitly say to stop the questions and do something else (setup_stop).
  it("with no offer open, a no to going on never pauses; an explicit stop does", () => {
    const fresh = [{ id: "2000000001000-a", who: "Jaya", text: "later" }];
    expect(offerAnswer(emptySetup(), fresh, { setupContinue: false, answered: [] })).toEqual({ offer: null, paused: false });
    expect(offerAnswer(emptySetup(), fresh, { setupContinue: null, setupStop: true, answered: [] })).toEqual({ offer: null, paused: true });
    expect(offerAnswer(offered, fresh, { setupContinue: false, answered: [] })).toEqual({ offer: null, paused: true });
  });
  it("the Butler's own lines never answer it", () => {
    expect(offerAnswer(offered, [{ who: "Assistant", text: "Here is today" }], none).offer).toBe(offered.offer);
  });
});

describe("a setup question closes only when it was asked", () => {
  const RECALL = "You said the cook comes twice a day: which meals does she make at each visit, and at what times?";
  const handed = { ...emptySetup(), handedOut: ["cook"], handedAt: { cook: new Date(2_000_000_000_000).toISOString() }, handedAsk: { cook: RECALL } };
  const reply = { id: "2000000009000-r", who: "Jaya", text: "Tell me what should we make today" };

  it("a reply after a plan went out in its place leaves it open (prod, 7 Dec)", () => {
    const plan = { id: "2000000005000-p", who: "Assistant", text: "Today: Breakfast: Poha. Lunch: Dal, rice. Dinner: Phulka, lauki." };
    expect(closeHandedOut(handed, [plan, reply], true, none)).toEqual({ closed: [], open: ["cook"] });
  });

  const none = { asked: [], answered: [] }, cookAsked = { asked: ["cook"], answered: [] };
  it("closed once the ask was sent, in any words: only the read says a question was asked", () => {
    const asked = { id: "2000000005000-q", who: "Assistant", text: "Twice a day, lovely! So who gets what, and when?" };
    expect(closeHandedOut(handed, [asked, { ...reply, text: "Breakfast and lunch at 8, dinner at 6" }], true, cookAsked).closed).toEqual(["cook"]);
  });

  it("an ask sent earlier, already in the chat Flock keeps, counts", () => {
    const setup = { ...handed, chat: [{ id: "2000000005000-q", who: "Assistant", text: RECALL }] };
    expect(closeHandedOut(setup, [reply], true, cookAsked).closed).toEqual(["cook"]);
  });

  it("a read that names nothing, or a misspelt id, leaves it open; one that says the lines answer it closes it", () => {
    expect(closeHandedOut(handed, [reply], true, none).open).toEqual(["cook"]);
    expect(closeHandedOut(handed, [reply], true, { asked: ["coook"], answered: [] }).open).toEqual(["cook"]);
    expect(closeHandedOut(handed, [reply], true, { asked: [], answered: ["cook"] }).closed).toEqual(["cook"]);
  });

  it("a quick plan during the questions takes back what was handed out: it was not asked", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Poha.", question: "" }] });
    const k = await home(model, ["whoCooks"]);
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, handedOut: ["cook", "connectLater"], handedAt: { cook: "2026-12-07T09:00:00Z", connectLater: "2026-12-07T09:00:00Z" }, handedAsk: { cook: RECALL } } }, "test");
    await k.op("plan", { from: "2026-12-07", days: 1 });
    expect(setup(k).handedOut).toEqual(["connectLater"]);
    expect(setup(k).handedAsk).toEqual({});
  });
});

describe("a skipped meal (owner, 7 Dec, Esha)", () => {
  const BLD = { meals: [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" }], where: [], cooks: [], words: [] };
  async function esha(model: ReturnType<typeof fakeModel>, answered = ["whoCooks", "cook", "otherDays", "roles", "lunchWhere", "childSame"]) {
    const k = await boot({ model, now: NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, routine: BLD }, setup: { ...s.setup, answered } }, "test");
    return k;
  }

  it("\"breakfast we can decide later\" is skipped: never asked again, not even in part", async () => {
    const model = fakeModel({ read: [read({ skipped: ["familyBreakfast"], answered: ["familyLunch", "familyDinner"], partly: [{ id: "familyBreakfast", ask: "You mentioned sandwich for breakfast. Anything to add?" }] })] });
    const k = await esha(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "Breakfast we can decide later. First help with lunch and dinner", who: "Esha" }] });
    expect(setup(k).skipped).toContain("familyBreakfast");
    expect(setup(k).recall?.familyBreakfast).toBeUndefined();
    expect(r.focus).not.toContain("breakfast");
  });

  it("a skipped meal is not planned; the read sees it as skipped, and asking for it brings it back", async () => {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Your week.", question: "" }], read: [read({ answered: ["familyBreakfast"] })] });
    const k = await esha(model, [...ALL.filter((id) => id !== "familyBreakfast")]);
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, skipped: ["familyBreakfast"] } }, "test");
    await k.op("plan", {});
    const planned = model.calls.find((c) => c.purpose === "plan")!.user;
    expect(planned).not.toMatch(/\|Breakfast/);
    expect(planned).toContain("2026-12-08|Lunch");
    await tellAndUpdate(k, { lines: [{ text: "ok plan breakfast too now", who: "Esha" }] });
    expect(model.calls.find((c) => c.purpose === "read")!.user).toContain("familyBreakfast: (skipped");
    expect(setup(k).skipped).not.toContain("familyBreakfast");
  });

  it("skipping a meal takes it off the plan from today on: an earlier quick plan's breakfast is not shown again (e2e, 7 Dec)", async () => {
    const light = (req: ModelRequest) => ({ meals: (asked(req).meals).map((m) => ({ ...m, dishes: ["Moong dal khichdi"], plates: [{ who: "household", dishes: ["Moong dal khichdi"] }] })) });
    const model = fakeModel({ plan: [asked, light], score: [allPass([])], reply: [{ message: "Today.", question: "" }, { message: "Lunch is lighter now.", question: "" }],
      read: [read({ skipped: ["familyBreakfast"], answered: ["familyLunch", "familyDinner"], touches: [{ date: "2026-12-07", meal: "Lunch", want: "something light" }] })] });
    const k = await esha(model);
    const plans = k.planner.week.plans;
    // Yesterday's breakfast is history; today's comes from a quick plan before the skip.
    plans.save([{ date: "2026-12-06", meal: "Breakfast", status: "cook", dishes: ["Upma"], plates: [{ who: "household", dishes: ["Upma"] }] }], "app");
    await k.op("plan", { from: "2026-12-07", days: 1 });
    expect(plans.list("2026-12-07", "2026-12-07").map((m) => m.meal)).toContain("Breakfast");
    const r = await tellAndUpdate(k, { lines: [{ text: "Leave breakfast, decide later. Plan lunch and dinner", who: "Esha" }] });
    expect(setup(k).skipped).toContain("familyBreakfast");
    expect(r.facts.changed.map((m: any) => m.meal)).toEqual(["Lunch"]);
    expect(JSON.stringify(r.facts)).not.toMatch(/breakfast/i);
    expect(plans.list("2026-12-07", "2026-12-31").some((m) => m.meal === "Breakfast")).toBe(false);
    expect(plans.list("2026-12-07", "2026-12-07").map((m) => m.meal).sort()).toEqual(["Dinner", "Lunch"]);
    expect(plans.list("2026-12-06", "2026-12-06").map((m) => m.dishes)).toEqual([["Upma"]]);
  });

  it("a home saved before 5.3.0 with a meal both skipped and answered keeps its plan (prod, 7 Dec)", async () => {
    const model = fakeModel({ read: [read({})], reply: [{ message: "Noted.", question: "" }] });
    const k = await esha(model, [...ALL]);
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, skipped: ["familyBreakfast", "familyLunch", "familyDinner"] } }, "test");
    const plans = k.planner.week.plans;
    plans.save(["Breakfast", "Lunch", "Dinner"].map((meal) => ({ date: "2026-12-08", meal, status: "cook" as const, dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })), "app");
    await tellAndUpdate(k, { lines: [{ text: "thanks", who: "Esha" }] });
    expect(plans.list("2026-12-08", "2026-12-08").map((m) => m.meal).sort()).toEqual(["Breakfast", "Dinner", "Lunch"]);
  });

  it("an answered meal skipped later is skipped", async () => {
    const model = fakeModel({ read: [read({ skipped: ["familyBreakfast"] })], reply: [{ message: "Noted.", question: "" }] });
    const k = await esha(model, [...ALL]);
    await tellAndUpdate(k, { lines: [{ text: "leave breakfast for now", who: "Esha" }] });
    expect(setup(k).skipped).toContain("familyBreakfast");
    expect(setup(k).answered).not.toContain("familyBreakfast");
  });

  it("the read prompt: a loose answer naming dishes answers; \"leave X\" skips, never partly", async () => {
    const { READ_SYSTEM } = await import("./read");
    expect(READ_SYSTEM).toContain("never in \"partly\"");
    expect(READ_SYSTEM).toContain("\"leave breakfast\"");
  });
});
