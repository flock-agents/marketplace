// The connect offer once more, after the first plan (owner, 9 Dec): a "later" at the start is offered again once, after the first
// plan is made; never a second time, never when an app is connected, never before the plan. It waits for their OK to the first
// plan (owner, 10 Dec: the first plan's messages end with its own question; the rest of the week and the Week page come first).
import { describe, expect, it } from "bun:test";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { setupStatus, type StatusInput } from "./setup";
import { setupFocus } from "../setupFocus";
import { REOFFER_ASK } from "./grocery";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";

const NOW = new Date("2026-12-01T10:00:00");
const PLAN = { from: "2026-12-02", to: "2026-12-08" };
const input = (setup: Partial<Stored["setup"]> = {}, apps: StatusInput["apps"] = { named: [], connected: [] }): StatusInput => ({
  stored: { household: emptyHousehold(), setup: { ...emptySetup(), ...setup } },
  facts: { people: [], cookName: null, hasCook: false }, apps, now: NOW });
/** The first plan OK'd (its week behind it for a status built with the plan rows: no rest of the week left to plan). */
const OKD = { settledAt: "2026-12-01T09:00:00Z", feedbackAt: "2026-12-01T09:00:00Z" };
const PAST = { from: "2026-11-24", to: "2026-11-26" };
const LATER = { answered: ["apps", "connectLater"], ...OKD };

describe("the connect offer once more with the first plan", () => {
  it("not with the first plan itself: it waits for their OK", () => {
    const s = setupStatus(input({ answered: ["apps", "connectLater"], firstPlan: PLAN }, { named: ["zepto"], connected: [] }));
    expect(s.reoffer).toBeUndefined();
    expect(s.step.do).toBe("ask_feedback");
    // OK'd, with the rest of the week still to plan: the rest comes first.
    const rest = setupStatus({ ...input({ ...LATER, firstPlan: { from: "2026-12-02", to: "2026-12-04" } }, { named: ["zepto"], connected: [] }), planned: ["2026-12-02", "2026-12-03", "2026-12-04"] });
    expect(rest.reoffer).toBeUndefined();
    expect(rest.step.do).toBe("plan_rest");
  });

  it("reoffer once after first plan", () => {
    const s = setupStatus(input({ ...LATER, firstPlan: PLAN }, { named: ["zepto"], connected: [] }));
    expect(s.step).toEqual({ do: "connect_apps", apps: ["zepto"] });
    expect(s.handOut).toEqual(["connectLater"]);
    expect(s.reoffer).toBe(true);
    const after = setupStatus(input({ ...LATER, firstPlan: PLAN, grocery: { reofferedAt: "2026-12-01T11:00:00Z" } }, { named: ["zepto"], connected: [] }));
    expect(after.step.do).not.toBe("connect_apps");
    expect(after.reoffer).toBeUndefined();
    const done = setupStatus(input({ ...LATER, firstPlan: PLAN, feedbackAt: "2026-12-01T12:00:00Z", doneAt: "2026-12-01T12:00:00Z", grocery: { reofferedAt: "2026-12-01T11:00:00Z" } }, { named: ["zepto"], connected: [] }));
    expect(done.step.do).toBe("done");
  });

  it("offers the five when no app was named", () => {
    const s = setupStatus(input({ ...LATER, firstPlan: PLAN }));
    expect(s.step).toEqual({ do: "connect_apps", apps: ["zepto", "swiggy-instamart", "zomato-blinkit", "bigbasket", "amazon"] });
  });

  // Live replay 9 Dec, run A: "later" to the which-apps question closes only "apps"; no app named, so no connect offer was
  // made at all. The owner's rule (9 Dec: a "later" is offered again once with the first plan) covers it: the five, once.
  it("a later to the which-apps question gets the five once with the first plan", () => {
    const s = setupStatus(input({ answered: ["apps"], ...OKD, firstPlan: PLAN }));
    expect(s.step).toEqual({ do: "connect_apps", apps: ["zepto", "swiggy-instamart", "zomato-blinkit", "bigbasket", "amazon"] });
    expect(s.reoffer).toBe(true);
    const after = setupStatus(input({ answered: ["apps"], ...OKD, firstPlan: PLAN, grocery: { reofferedAt: "2026-12-01T11:00:00Z" } }));
    expect(after.reoffer).toBeUndefined();
    expect(setupStatus(input({ answered: ["apps"] })).reoffer).toBeUndefined();
  });

  it("no reoffer when connected", () => {
    const s = setupStatus(input({ ...LATER, firstPlan: PLAN }, { named: ["zepto"], connected: ["zepto"] }));
    expect(s.step.do).not.toBe("connect_apps");
    expect(s.reoffer).toBeUndefined();
  });

  it("no reoffer before the plan", () => {
    const s = setupStatus(input(LATER, { named: ["zepto"], connected: [] }));
    expect(s.reoffer).toBeUndefined();
    expect(s.step.do).toBe("ask");
  });

  // Same shape as C1 (re-review): a status read never keeps the re-offer as sent; only a tell does.
  it("read, read, then tell: the re-offer reaches the family once", async () => {
    expect(REOFFER_ASK).toBe("Want me to connect your grocery app now? Then I can tell you every evening what is running low.");
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet, quiet] }), now: () => NOW });
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, setup: { ...cur.setup, ...LATER, firstPlan: PAST } }, "app");
    for (let n = 0; n < 2; n++) {
      const read = await k.op("status");
      expect(read.focus).toContain(REOFFER_ASK);
      expect(read.act_now).toBe(true);
      expect(k.planner.week.households.load().setup.grocery?.reofferedAt ?? null).toBeNull();
    }
    const first = await k.op("tell", { lines: [{ id: `${NOW.getTime() - 60_000}-a`, text: "thanks", who: "Owner" }] });
    expect(first.focus).not.toContain(REOFFER_ASK);
    const second = await k.op("tell", { lines: [{ id: `${NOW.getTime() + 60_000}-b`, text: "ok", who: "Owner" }] });
    // Its own message (owner, 9 Dec): never inside the plan's message, once in all.
    expect([first, second].filter((r) => String(r.message ?? "").includes(REOFFER_ASK)).length).toBe(0);
    expect([first, second].filter((r) => r.then_send === REOFFER_ASK).length).toBe(1);
    expect(k.planner.week.households.load().setup.grocery?.reofferedAt).toBeTruthy();
    const after = await k.op("status");
    expect(after.focus).not.toContain(REOFFER_ASK);
    expect(after.act_now).toBeUndefined();
  });

  it("the Butler sent the re-offer: the tell keeps it as sent and never appends it again", async () => {
    const k = await boot({ model: fakeModel({}), now: () => NOW });
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, setup: { ...cur.setup, ...LATER, firstPlan: PAST } }, "app");
    await k.op("status");
    const r = await k.op("tell", { chat: [{ id: `${NOW.getTime() - 60_000}-q`, who: "Butler", text: REOFFER_ASK }] });
    expect(String(r.message ?? "")).not.toContain(REOFFER_ASK);
    expect(k.planner.week.households.load().setup.grocery?.reofferedAt).toBeTruthy();
    expect((await k.op("status")).focus).not.toContain(REOFFER_ASK);
  });

  // M2 (final review): the re-offer is the planner's words only, with the apps by name.
  it("the re-offer focus sends only REOFFER_ASK, with the apps' names", () => {
    const f = setupFocus(setupStatus(input({ ...LATER, firstPlan: PLAN }, { named: ["zepto", "zomato-blinkit"], connected: [] }))).focus;
    expect(f).toContain(REOFFER_ASK);
    expect(f).not.toContain("Offer once, in one short question");
    expect(f).toContain("(Zepto and Blinkit)");
    expect(f).not.toContain("zomato-blinkit");
  });

  // Live replay 9 Dec: the first plan made with plan (not tell) was left for the Butler to send, and it sent neither the plan
  // nor the re-offer, only its own merged question. Flock posts the first plan itself; the re-offer waits for their OK (owner,
  // 10 Dec), then goes as then_send, its own message after the rest of the week and the Week page message.
  it("the first plan by plan: posted by Flock, no re-offer with it; their OK brings the rest, the Week page, then the re-offer", async () => {
    const asked = (req: any) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m: any) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
    const { allPass } = await import("./fakeModel.fixture");
    const ok = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: true, question: null };
    const k = await boot({ model: fakeModel({ read: [ok], plan: [asked, asked], score: [allPass([]), allPass([])], reply: [{ message: "", question: "" }, { message: "", question: "" }] }), now: () => new Date("2026-12-03T05:00:00") });
    const cur = k.planner.week.households.load();
    const all = ["whoCooks", "cook", "prepHabit", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently", "apps"];
    k.planner.week.households.save({ ...cur, household: { ...cur.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } }, setup: { ...cur.setup, answered: all } }, "test");
    const r = await k.op("plan", {});
    expect(r.ok).toBe(true);
    expect(k.planner.week.households.load().setup.firstPlan).toBeTruthy();
    expect(r.post_message).toBe(true);
    expect(String(r.message)).not.toContain(REOFFER_ASK);
    expect(r.then_send).toBeUndefined();
    expect(k.planner.week.households.load().setup.grocery?.reofferedAt ?? null).toBeNull();
    const yes = await k.op("tell", { lines: [{ id: `${new Date("2026-12-03T05:00:00").getTime() + 60_000}-a`, text: "ok", who: "Owner" }] });
    const msgs = yes.messages as string[];
    expect(msgs).toHaveLength(2);
    expect(msgs[1]).toMatch(/\[Week page\]\(\S*\)$/);
    expect(String(yes.message)).not.toContain(REOFFER_ASK);
    expect(yes.then_send).toBe(REOFFER_ASK);
    expect(k.planner.week.households.load().setup.grocery?.reofferedAt).toBeTruthy();
  });
});
