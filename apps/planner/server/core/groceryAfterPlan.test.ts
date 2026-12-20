// The grocery question after the first plan (owner, 17 Dec; it replaces the connect offer once more of 9 Dec): with the reply to
// their OK to the 3-day plan, after the rest of the week and the Week page message, whatever they said before; with the reply
// to a change to it; or, when the plan had no reply at all, once on the next morning's 9 am message, led by the week's page
// (owner, 18 Dec: "it was supposed to go on the 9 am reminder"). Asked once: with no reply to it nothing more is said about
// groceries until they write. The 3-day plan is the setup-complete step (owner, 17 Dec; restated 18 Dec): setup reports done
// (`done: true`, setup.doneAt) as soon as the first plan went; everything after it is an ordinary follow-up in a finished home,
// and how it goes from here is told once, at an answer in their own turn (setup.toldAt).
import { describe, expect, it } from "bun:test";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { firstPlanOpen, groceryMorningDue, HOW_IT_WORKS_NEXT, HOW_IT_WORKS_NO_SHOP, SETUP_DONE_TOLD, setupStatus, type StatusInput } from "./setup";
import { AFTER_PLAN_FOCUS, GROCERY_ASKED, setupFocus } from "../setupFocus";
import { GROCERY_ASK, groceryMorningAsk } from "./grocery";
import { connectLineDue } from "../reminderAsks";
import { boot } from "../testkit";
import { routines } from "../routines";
import { routineEnv } from "../routines/ctx";
import { readFileSync } from "fs";
import { join } from "path";
import { UPDATE_PLAN_NEXT, UPDATE_PLAN_NEXT_THEN } from "./routes";
import { allPass, fakeModel, said } from "./fakeModel.fixture";

const NOW = new Date("2026-12-01T10:00:00");
const PLAN = { from: "2026-12-02", to: "2026-12-04" };
const input = (setup: Partial<Stored["setup"]> = {}, apps: StatusInput["apps"] = { named: [], connected: [] }, now = NOW): StatusInput => ({
  stored: { household: emptyHousehold(), setup: { ...emptySetup(), ...setup } },
  facts: { people: [], cookName: null, hasCook: false }, apps, now });
/** When the first plans below went: 17:00 India time. */
const SENT_AT = new Date("2026-12-01T17:00:00+05:30").toISOString();
const OKD = { settledAt: "2026-12-01T09:00:00Z", feedbackAt: "2026-12-01T09:00:00Z" };
const WEEK = (from: string) => Array.from({ length: 7 }, (_, n) => { const d = new Date(`${from}T00:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString("en-CA"); });

describe("the grocery question with the reply to the first plan's OK", () => {
  it("OK'd, the rest of the week planned, no app named or connected: the question, with act_now until a tell keeps it", () => {
    const s = setupStatus({ ...input({ ...OKD, firstPlan: PLAN }), planned: WEEK(PLAN.from) });
    expect(s.step).toEqual({ do: "grocery_apps" });
    expect(s.groceryAsk).toBe(GROCERY_ASK);
    expect(s.handOut).toEqual([]);
    expect(setupFocus(s).act_now).toBe(true);
    expect(setupFocus(s).focus).toContain(GROCERY_ASK);
    // It no longer waits on an earlier "later": nothing was ever declined here. Setup is done all the same: it is a follow-up.
    expect(s.stage).toBe("done");
    expect(s.tellsHow).toBeUndefined();
  });

  it("never with the first plan itself, with the rest of the week still to plan, or before the plan", () => {
    expect(setupStatus(input({ firstPlan: PLAN })).step.do).toBe("after_plan");
    const rest = setupStatus({ ...input({ ...OKD, firstPlan: PLAN }), planned: ["2026-12-02", "2026-12-03", "2026-12-04"] });
    expect(rest.step.do).toBe("after_plan");
    expect(rest.stage).toBe("done");
    expect(rest.groceryAsk).toBeUndefined();
    expect(setupStatus(input(OKD)).groceryAsk).toBeUndefined();
  });

  it("not when an app is named or connected (the connect offer as before), not once answered, not once they were told how it works", () => {
    expect(setupStatus(input({ ...OKD, firstPlan: PLAN }, { named: ["zepto"], connected: [] })).step).toEqual({ do: "connect_apps", apps: ["zepto"] });
    expect(setupStatus(input({ ...OKD, firstPlan: PLAN }, { named: ["zepto"], connected: ["zepto"] })).groceryAsk).toBeUndefined();
    expect(setupStatus(input({ ...OKD, firstPlan: PLAN, answered: ["apps"] })).step.do).not.toBe("grocery_apps");
    expect(setupStatus(input({ ...OKD, firstPlan: PLAN, doneAt: OKD.settledAt, toldAt: OKD.settledAt })).step.do).toBe("done");
    // Done from the plan on but not told yet (toldAt null): the question still goes with the reply to their OK.
    expect(setupStatus({ ...input({ ...OKD, firstPlan: PLAN, doneAt: OKD.settledAt, toldAt: null }), planned: WEEK(PLAN.from) }).groceryAsk).toBe(GROCERY_ASK);
  });

  it("once asked: waiting for their reply, handed out (any reply closes it), asked never again and no act_now", () => {
    const s = setupStatus(input({ ...OKD, firstPlan: PLAN, grocery: { askedAt: "2026-12-01T09:05:00Z" } }));
    expect(s.step).toEqual({ do: "grocery_apps" });
    expect(s.groceryAsk).toBeUndefined();
    expect(s.handOut).toEqual(["apps", "connectLater"]);
    const f = setupFocus(s);
    expect(f.act_now).toBeUndefined();
    expect(f.focus).toContain(GROCERY_ASKED);
    expect(f.focus).not.toContain(GROCERY_ASK);
    // Their reply (any) closes it: the setup moves on.
    expect(setupStatus(input({ ...OKD, firstPlan: PLAN, answered: ["apps", "connectLater"], grocery: { askedAt: "2026-12-01T09:05:00Z" } })).stage).toBe("done");
  });

  it("the focus: naming apps is the yes, the first named is the main app, each is signed in; orders are never read here", () => {
    const f = setupFocus(setupStatus(input({ ...OKD, firstPlan: PLAN, grocery: { askedAt: "2026-12-01T09:05:00Z" } }))).focus;
    expect(f).toMatch(/main: the first app they named/);
    expect(f).toMatch(/On a yes, connect it at once/);
    expect(f).not.toContain("Offer once, in one short question");
    expect(f).not.toMatch(/which is your main app/i);
    expect(f).toMatch(/never read or import its orders here/i);
  });

  it("a tell: their OK brings the rest of the week, the Week page message, then the grocery question, in that same reply", async () => {
    const at = new Date("2026-12-03T05:00:00");
    const asked = (req: any) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m: any) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
    const ok = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: true, question: null };
    const k = await boot({ model: fakeModel({ read: [ok], plan: [asked, asked], score: [allPass([]), allPass([])], reply: [{ message: "", question: "" }, { message: "", question: "" }] }), now: () => at });
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } },
      setup: { ...cur.setup, answered: ["familyBreakfast", "familyLunch", "familyDinner", "special"] } }, "test");
    const first = await k.op("plan", {});
    expect(first.ok).toBe(true);
    expect(k.planner.week.households.load().setup.firstPlan?.sentAt).toBe(at.toISOString());
    expect(String(first.message)).not.toContain(GROCERY_ASK);
    expect(first.then_send).toBeUndefined();
    // Setup is done the moment the plan went (owner, 18 Dec): the next status says so and keeps it; nothing told yet.
    const read = await k.op("status");
    expect(read.done).toBe(true);
    expect(read.focus).toContain(AFTER_PLAN_FOCUS);
    expect(k.planner.week.households.load().setup).toMatchObject({ doneAt: at.toISOString(), toldAt: null });
    const yes = await k.op("tell", { lines: [{ id: `${at.getTime() + 60_000}-a`, text: "ok", who: "Owner" }] });
    // After the first plan (owner 19 Dec; 5.7.0-beta.7): the rest of the week and the Week page link as facts; the grocery
    // question alone in `message`, posted as written.
    expect(yes.messages).toBeUndefined();
    expect(yes.message).toBe(GROCERY_ASK);
    expect(yes.post_message).toBe(true);
    expect(yes.facts.notes.some((n: string) => n.startsWith("The rest of the week is planned"))).toBe(true);
    expect(yes.facts.week_link).toMatch(/#\/week/);
    expect(yes.then_send).toBeUndefined();
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeTruthy();
    const after = await k.op("status");
    expect(after.focus).toContain(GROCERY_ASKED);
    expect(after.act_now).toBeUndefined();
    expect(after.done).toBe(true);
  });
});

describe("the grocery question with the reply to a change to the first plan", () => {
  it("a change applied (firstPlan.changed): due now, with the reply that shows it; asked once, so not on the morning message after", () => {
    expect(setupStatus(input({ firstPlan: PLAN, feedbackAt: OKD.feedbackAt })).groceryAsk).toBeUndefined();
    const changed = setupStatus({ ...input({ firstPlan: { ...PLAN, changed: OKD.feedbackAt }, feedbackAt: OKD.feedbackAt }), planned: ["2026-12-02", "2026-12-03", "2026-12-04"] });
    expect(changed.step).toEqual({ do: "grocery_apps" });
    expect(changed.groceryAsk).toBe(GROCERY_ASK);
    const asked = { firstPlan: { ...PLAN, sent: "2026-12-01", sentAt: SENT_AT, changed: OKD.feedbackAt }, feedbackAt: OKD.feedbackAt, grocery: { askedAt: OKD.feedbackAt } };
    // The evening's question unanswered by the next morning: still handed out (any reply closes it), never asked again.
    const morning = setupStatus(input(asked, undefined, new Date("2026-12-02T10:00:00+05:30")));
    expect(morning.handOut).toEqual(["apps", "connectLater"]);
    expect(morning.groceryAsk).toBeUndefined();
    expect(morning.stage).toBe("done");
    expect(groceryMorningDue({ ...emptySetup(), ...asked }, { named: [], connected: [], connections: [] }, "2026-12-02")).toBe(false);
  });

  it("an answer naming apps closes the question but still connects them: the focus says connect it here", () => {
    const s = setupStatus(input({ ...OKD, firstPlan: PLAN, answered: ["apps", "connectLater"], grocery: { askedAt: OKD.feedbackAt, declined: ["self"] } }, { named: ["zepto"], connected: [] }));
    expect(s.stage).toBe("done");
    expect(setupFocus(s).focus).toContain('connect it here in this chat');
  });

  it("a tell with a change to the open first plan: the plan shown again, then the grocery question, once", async () => {
    const at = new Date("2026-12-03T05:00:00");
    const planOf = (dish: string) => (req: any) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m: any) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] })) });
    const change = { touches: [{ date: "2026-12-03", meal: "Dinner", want: "khichdi", keep: "this_time" }], answered: [], skipped: [], saved: ["Dinner today: khichdi"], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [change], plan: [planOf("Poha"), planOf("Khichdi")], score: [allPass([]), allPass([])], reply: [{ message: "", question: "" }, { message: "", question: "" }] }), now: () => at });
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } },
      setup: { ...cur.setup, answered: ["familyBreakfast", "familyLunch", "familyDinner", "special"] } }, "test");
    expect((await k.op("plan", {})).ok).toBe(true);
    const r = await k.op("tell", { lines: [{ id: `${at.getTime() + 60_000}-a`, text: "make khichdi tonight", who: "Owner" }] });
    // Stage's answers (see above): the grocery question once, alone in `message`.
    expect(said(r)).toEndWith(GROCERY_ASK);
    expect(said(r).split(GROCERY_ASK)).toHaveLength(2);
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeTruthy();
  });
});

describe("a first plan with no reply: the grocery question on the next 9 am message", () => {
  const sent = { ...PLAN, sent: "2026-12-01", sentAt: SENT_AT };
  const none = { named: [], connected: [], connections: [] };
  const setupOf = (o: Partial<Stored["setup"]> = {}): Stored["setup"] => ({ ...emptySetup(), firstPlan: sent, ...o });

  it("never from the status: the status waits (after_plan) and says setup is done", () => {
    const s = setupStatus(input({ firstPlan: sent }, undefined, new Date("2026-12-02T09:30:00+05:30")));
    expect(s.step.do).toBe("after_plan");
    expect(s.stage).toBe("done");
    expect(s.groceryAsk).toBeUndefined();
    expect(setupFocus(s).act_now).toBeUndefined();
  });

  it("due on a morning after the day the plan went, its week not over, no reply, no app, never asked", () => {
    expect(groceryMorningDue(setupOf(), none, "2026-12-01")).toBe(false);
    expect(groceryMorningDue(setupOf(), none, "2026-12-02")).toBe(true);
    expect(groceryMorningDue(setupOf({ doneAt: SENT_AT, toldAt: null }), none, "2026-12-02")).toBe(true);
    // A later morning still, until the first plan's week is over.
    expect(groceryMorningDue(setupOf(), none, "2026-12-08")).toBe(true);
    expect(groceryMorningDue(setupOf(), none, "2026-12-09")).toBe(false);
    expect(groceryMorningDue(setupOf({ feedbackAt: "2026-12-01T20:00:00Z" }), none, "2026-12-02")).toBe(false);
    expect(groceryMorningDue(setupOf({ settledAt: "2026-12-01T20:00:00Z" }), none, "2026-12-02")).toBe(false);
    expect(groceryMorningDue(setupOf({ grocery: { askedAt: "2026-12-02T03:30:00Z" } }), none, "2026-12-03")).toBe(false);
    expect(groceryMorningDue(setupOf({ answered: ["apps"] }), none, "2026-12-02")).toBe(false);
    expect(groceryMorningDue(setupOf(), { ...none, named: ["zepto"] }, "2026-12-02")).toBe(false);
    // A setup closed by an earlier build: never.
    expect(groceryMorningDue(setupOf({ doneAt: SENT_AT }), none, "2026-12-02")).toBe(false);
    // A first plan kept with no day it went: from the morning after its first day.
    expect(groceryMorningDue(setupOf({ firstPlan: PLAN }), none, "2026-12-02")).toBe(false);
    expect(groceryMorningDue(setupOf({ firstPlan: PLAN }), none, "2026-12-03")).toBe(true);
  });

  /** A home whose first plan (Tue 24 Nov to Thu 26 Nov) went on Monday 23 Nov and had no reply: Tuesday morning's run. */
  async function home(o: { meals?: boolean } = {}) {
    const MON = "2026-11-23", TUE = "2026-11-24", WED = "2026-11-25";
    let t = new Date(2026, 10, 24, 9, 0).getTime();
    const k = await boot({ now: () => new Date(t), model: fakeModel({ read: [{ touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null }] }) });
    k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), answered: ["familyDinner", "special"],
      firstPlan: { from: TUE, to: "2026-11-26", sent: MON, sentAt: new Date(2026, 10, 23, 17, 0).toISOString() } } }, "app");
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    if (o.meals !== false) k.plan([{ date: WED, slot: "Dinner", dishes: [{ name: "Rajma" }] }]);
    routineEnv.week = k.planner.week;
    routineEnv.cycle = { topUp: async () => ({ ok: true, filled: [] }) } as never;
    const wakes: { data: any }[] = [];
    const ctx = { kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: { type: "schedule", cron: "0 9 * * *" } }, platform: {},
      wakeAgent: async (_m: string, data?: unknown) => { wakes.push({ data }); return { ok: true }; } };
    const run = (day: number) => { t = new Date(2026, 10, day, 9, 0).getTime(); return routines["evening-reminder"](ctx as never, new Date(t)); };
    const get = (date: string): Promise<any> => k.op("get_reminder", { which: "morning", date });
    return Object.assign(k, { wakes, run, get, WED, clock: (d: Date) => { t = d.getTime(); } });
  }
  const LINK = "/a/t/?flock_scope=app#/week?week=2026-11-23";

  it("the morning message carries it once, last, with the week's page; built again it says it again; never on a later morning", async () => {
    const k = await home();
    await k.run(24);
    expect(k.wakes).toHaveLength(1);
    const r = await k.get(k.WED);
    expect(r.messages).toHaveLength(2);
    expect(r.messages[0]).toContain("Rajma");
    expect(r.messages[1]).toBe(groceryMorningAsk(LINK));
    expect(r.messages[1]).toBe(`Your week is planned: [Week page](${LINK}).\n\n${GROCERY_ASK}`);
    const setup = k.planner.week.households.load().setup;
    expect(setup.grocery?.askedAt).toBeTruthy();
    expect(setup.grocery?.askedIn).toBe(`${k.WED}:morning`);
    expect(setup.handedOut).toEqual(expect.arrayContaining(["apps", "connectLater"]));
    // The agent's second call of the same message: the same lines.
    expect((await k.get(k.WED)).messages).toEqual(r.messages);
    // The next morning: not again, and no connect line either (the question went).
    k.plan([{ date: "2026-11-26", slot: "Dinner", dishes: [{ name: "Dal" }] }]);
    k.clock(new Date(2026, 10, 25, 9, 0));
    const next = await k.get("2026-11-26");
    expect(next.messages.join("\n")).not.toContain(GROCERY_ASK);
    expect(next.messages.join("\n")).not.toContain("connect your grocery app");
  });

  it("a morning with nothing else to say is still sent, for the question alone", async () => {
    const k = await home({ meals: false });
    await k.run(24);
    expect(k.wakes).toHaveLength(1);
    const r = await k.get(k.WED);
    expect(r.empty).toBe(false);
    expect(r.messages).toEqual([groceryMorningAsk(LINK)]);
  });

  it("any reply after it is its answer: closed, never asked again, and they are told how it works, once", async () => {
    const k = await home();
    await k.get(k.WED);
    k.clock(new Date(2026, 10, 24, 9, 30));
    const r = await k.op("tell", { chat: [{ id: `${new Date(2026, 10, 24, 9, 0, 5).getTime()}-q`, who: "Butler", text: groceryMorningAsk(LINK) },
      { id: `${new Date(2026, 10, 24, 9, 20).getTime()}-a`, who: "Owner", text: "not now" }] });
    const setup = k.planner.week.households.load().setup;
    expect(setup.answered).toEqual(expect.arrayContaining(["apps", "connectLater"]));
    expect(r.done).toBe(true);
    expect(r.focus).toContain(HOW_IT_WORKS_NO_SHOP);
    expect(String(r.message ?? "")).not.toContain(GROCERY_ASK);
    expect(setup.toldAt).toBeTruthy();
    const after = await k.op("status");
    expect(after.focus).toContain(SETUP_DONE_TOLD);
    expect(after.focus).not.toContain(HOW_IT_WORKS_NO_SHOP);
  });

  it("the morning's connect line waits while the grocery question may still come", () => {
    const shop = { connected: [], connections: [] };
    expect(connectLineDue(input({ ...OKD, firstPlan: PLAN, doneAt: OKD.settledAt }).stored, shop, "k", "2026-12-02")).toBe(true);
    expect(connectLineDue(input({ ...OKD, firstPlan: PLAN, doneAt: OKD.settledAt, grocery: { askedAt: "2026-12-01T09:05:00Z" } }).stored, shop, "k", "2026-12-02")).toBe(false);
    // Done from the plan on, no reply yet: the 9 am question is still to come, so no connect line.
    expect(connectLineDue(input({ firstPlan: { ...PLAN, sent: "2026-12-01" }, doneAt: SENT_AT, toldAt: null }).stored, shop, "k", "2026-12-02")).toBe(false);
  });
});

describe("setup is done the moment the first plan went (owner, 17 and 18 Dec)", () => {
  const at = (day: string, hour: number, minute = 0) => new Date(`${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+05:30`);
  const sentPlan = { ...PLAN, sent: "2026-12-01", sentAt: SENT_AT };
  const askedEvening = { ...OKD, firstPlan: sentPlan, grocery: { askedAt: "2026-12-01T14:30:00.000Z" } };

  it("from the plan on every status is done, no focus says setup is unfinished, and only the grocery question itself is ever act_now", () => {
    const states = [
      setupStatus(input({ firstPlan: sentPlan }, undefined, at("2026-12-01", 17, 1))),
      setupStatus(input(askedEvening, undefined, at("2026-12-01", 21))),
      setupStatus(input({ ...OKD, firstPlan: sentPlan }, { named: ["zepto"], connected: [] }, at("2026-12-01", 21))),
      setupStatus({ ...input({ ...OKD, firstPlan: sentPlan }, undefined, at("2026-12-01", 21)), planned: ["2026-12-02", "2026-12-03", "2026-12-04"] }),
    ];
    for (const s of states) {
      const f = setupFocus(s);
      expect(f.done).toBe(true);
      expect(f.focus).not.toMatch(/not finished|unfinished|Waiting for their reply/i);
      expect(f.act_now).toBeUndefined();
      expect(s.tellsHow).toBeUndefined();
    }
    expect(setupFocus(states[0]).focus).toContain(AFTER_PLAN_FOCUS);
  });

  it("the grocery question answered in their own turn: told how it works then, once; with no app connected, no cart and no ordering", () => {
    const s = setupStatus(input({ ...askedEvening, answered: ["apps", "connectLater"] }, undefined, at("2026-12-01", 21)));
    expect(s.stage).toBe("done");
    expect(s.tellsHow).toBe(true);
    expect(s.next).toBe(HOW_IT_WORKS_NO_SHOP);
    // What they are told (the line before the Butler's own instruction) names no cart, no ordering, no paying.
    expect(HOW_IT_WORKS_NO_SHOP.split(". Say nothing")[0]).not.toMatch(/cart|order|paid/);
    expect(HOW_IT_WORKS_NO_SHOP).toContain("Say nothing about a cart or ordering");
    expect(HOW_IT_WORKS_NO_SHOP).toContain("at 9 am tomorrow's meals; at 7 pm, only on a day with prep to do, what to do tonight;");
    expect(HOW_IT_WORKS_NO_SHOP).toContain("a reel they send can be saved as a recipe");
    // An app connected: the cart and the yes before ordering are told, as before.
    const shop = setupStatus(input({ ...askedEvening, answered: ["apps", "connectLater"] }, { named: ["zepto"], connected: ["zepto"] }, at("2026-12-01", 21)));
    expect(shop.next).toBe(HOW_IT_WORKS_NEXT);
    expect(HOW_IT_WORKS_NEXT).toContain("tomorrow's cart");
    // Done since the plan and told (toldAt): never told again.
    const told = setupStatus(input({ ...askedEvening, answered: ["apps", "connectLater"], doneAt: SENT_AT, toldAt: at("2026-12-01", 21).toISOString() }, undefined, at("2026-12-02", 9)));
    expect(told.next).toBe(SETUP_DONE_TOLD);
    expect(told.tellsHow).toBeUndefined();
  });

  it("asked the evening before, no answer: done all along, still waiting for any reply; nothing more about groceries", () => {
    const later = setupStatus(input({ ...askedEvening, doneAt: SENT_AT, toldAt: null }, undefined, at("2026-12-03", 9)));
    expect(later.stage).toBe("done");
    const f = setupFocus(later);
    expect(f.done).toBe(true);
    expect(f.act_now).toBeUndefined();
    expect(f.focus).toContain(GROCERY_ASKED);
    expect(f.focus).not.toContain("how it goes from here");
  });

  it("after done, an OK or a change is still the first plan's while its week runs (rest of the week, the changed plan)", () => {
    expect(firstPlanOpen({ firstPlan: sentPlan, settledAt: null }, "2026-12-02")).toBe(true);
    expect(firstPlanOpen({ firstPlan: sentPlan, settledAt: OKD.settledAt }, "2026-12-02")).toBe(false);
    expect(firstPlanOpen({ firstPlan: sentPlan, settledAt: null }, "2026-12-09")).toBe(false);
  });

  it("a tell: an OK after done plans the rest of the week and asks the grocery question, as before", async () => {
    const at2 = new Date("2026-12-03T05:00:00");
    const asked = (req: any) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m: any) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
    const ok = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: true, question: null };
    const k = await boot({ model: fakeModel({ read: [ok], plan: [asked, asked], score: [allPass([]), allPass([])], reply: [{ message: "", question: "" }, { message: "", question: "" }] }), now: () => at2 });
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } },
      setup: { ...cur.setup, answered: ["familyBreakfast", "familyLunch", "familyDinner", "special"] } }, "test");
    expect((await k.op("plan", {})).ok).toBe(true);
    expect((await k.op("status")).done).toBe(true);
    expect(k.planner.week.households.load().setup.doneAt).toBeTruthy();
    const yes = await k.op("tell", { lines: [{ id: `${at2.getTime() + 60_000}-a`, text: "ok", who: "Owner" }] });
    expect(yes.message).toBe(GROCERY_ASK);
    expect(yes.facts.week_link).toMatch(/#\/week/);
    expect(yes.done).toBe(true);
    expect(k.planner.week.households.load().setup.settledAt).toBeTruthy();
  });

  it("an old home mid-way (first plan sent, no doneAt kept): reads done at its next status, with nothing to migrate", async () => {
    const k = await boot({ now: () => at("2026-12-02", 8) });
    k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), firstPlan: sentPlan } }, "test");
    const r = await k.op("status");
    expect(r.done).toBe(true);
    expect(r.focus).toContain(AFTER_PLAN_FOCUS);
    expect(k.planner.week.households.load().setup).toMatchObject({ doneAt: at("2026-12-02", 8).toISOString(), toldAt: null });
  });

  it("a home closed by an earlier build (doneAt, no toldAt) stays as it was: told, nothing more asked", () => {
    const old = setupStatus({ ...input({ ...OKD, firstPlan: sentPlan, doneAt: SENT_AT }, undefined, at("2026-12-02", 9)), planned: WEEK(PLAN.from) });
    expect(old.step.do).toBe("done");
    expect(old.next).toBe(SETUP_DONE_TOLD);
    expect(old.groceryAsk).toBeUndefined();
  });
});

// Merged into 5.7.0-beta.5: stage's UPDATE_PLAN_NEXT_THEN (the grocery question as tell's own `message`, posted by Flock) is not in
// 5.7's answers; the question goes in tell's `ask` as worded, and update_plan's `next` is the same either way. Owner to decide.
describe("tell owes a plan update and holds the grocery question (routes.ts UPDATE_PLAN_NEXT_THEN, 17 Dec fix)", () => {
  // Family-b (a plan out for Saturday 12 Dec), as just past its first plan: OK'd, its week behind it, the grocery question due.
  const NOW_B = new Date("2026-12-08T12:00:00+05:30");
  const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, "../../evals/families/family-b.json"), "utf8"));
  const touch = { touches: [{ date: "2026-12-12", meal: "Dinner", want: "rajma", keep: "this_time" }], answered: [], skipped: [], partly: [], saved: ["rajma on Saturday dinner."], plan_ok: false, question: null };
  async function home(grocery: Stored["setup"]["grocery"] = {}) {
    const k = await boot({ model: fakeModel({ read: [touch] }), now: () => NOW_B });
    const f = fixture();
    k.planner.week.households.save({ household: { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars },
      setup: { ...f.setup, doneAt: null, firstPlan: { from: "2026-12-01", to: "2026-12-03", sent: "2026-12-08", sentAt: new Date("2026-12-08T11:00:00+05:30").toISOString() }, ...OKD, grocery } }, "fixture");
    k.planner.week.plans.save(f.plans, "fixture");
    return k;
  }

  it("next tells the Butler to answer from update_plan's facts and send this answer's own message (the grocery question) as written", async () => {
    const k = await home();
    const r = await k.op("tell", { lines: [{ id: `${NOW_B.getTime() + 1000}-x`, text: "change Saturday dinner to rajma", who: "Lata" }] });
    // Owner, 21 Dec: plan_update only says a change is needed; the Butler writes the change and its meals.
    expect(r.plan_update).toEqual({ kept: ["Saturday dinner: rajma, for this Saturday only"] });
    expect(r.message).toBe(GROCERY_ASK);
    expect(r.next).toBe(UPDATE_PLAN_NEXT_THEN);
    expect(UPDATE_PLAN_NEXT_THEN).toContain("This answer's own `message` is the Meal Planner's own question: it goes too, exactly as written, as its own message");
    expect(r.post_message).toBe(true);
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeTruthy();
  });

  it("with no message of its own (the grocery question already asked): update_plan alone", async () => {
    const k = await home({ askedAt: "2026-12-08T05:00:00.000Z" });
    const r = await k.op("tell", { lines: [{ id: `${NOW_B.getTime() + 1000}-x`, text: "change Saturday dinner to rajma", who: "Lata" }] });
    // Owner, 21 Dec: plan_update only says a change is needed; the Butler writes the change and its meals.
    expect(r.plan_update).toEqual({ kept: ["Saturday dinner: rajma, for this Saturday only"] });
    expect(r.message).toBeUndefined();
    expect(r.next).toBe(UPDATE_PLAN_NEXT);
  });
});
