// Grocery apps first (owner, 9 Dec): which apps they order on is the setup's first question, before who cooks, then the one
// connect offer; a "later" or "no" moves on to the interview's first round. No grocery step after the first plan's feedback.
import { describe, expect, it } from "bun:test";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { setupStatus, type StatusInput } from "./setup";
import { setupFocus } from "../setupFocus";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { GROCERY_ASK } from "./grocery";
import { NAMED_ONLY } from "../family";

const NOW = new Date("2026-12-01T10:00:00");
const input = (setup: Partial<Stored["setup"]> = {}, apps: StatusInput["apps"] = { named: [], connected: [] }): StatusInput => ({
  stored: { household: emptyHousehold(), setup: { ...emptySetup(), ...setup } },
  facts: { people: [], cookName: null, hasCook: false }, apps, now: NOW });

describe("grocery apps are the first setup question", () => {
  it("asks which apps first", () => {
    const s = setupStatus(input());
    expect(s.step).toEqual({ do: "grocery_apps" });
    expect(s.groceryAsk).toBe(true);
    expect(s.stage).toBe("asking");
    // Sent once: the planner's own question is not sent again, and it is handed out, so any next reply closes it.
    const sent = setupStatus(input({ grocery: { askedAt: "2026-12-01T09:00:00Z" } }));
    expect(sent.groceryAsk).toBeUndefined();
    expect(sent.handOut).toEqual(["apps"]);
  });

  it("a reply that names no app moves on to who cooks", async () => {
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet, quiet] }), now: () => NOW });
    const first = await k.op("tell", { lines: [{ id: `${NOW.getTime() - 60_000}-a`, text: "hi", who: "Owner" }] });
    expect(String(first.message)).toContain(GROCERY_ASK);
    await k.op("tell", { lines: [{ id: `${NOW.getTime() + 60_000}-b`, text: "we don't order online", who: "Owner" }] });
    expect(k.planner.week.households.load().setup.answered).toContain("apps");
    expect((await k.op("status")).focus).toContain("(id whoCooks)");
  });

  it("connect offer second", () => {
    const s = setupStatus(input({ answered: ["apps"] }, { named: ["zepto"], connected: [] }));
    expect(s.step).toEqual({ do: "connect_apps", apps: ["zepto"] });
    expect(s.handOut).toEqual(["connectLater"]);
    expect(s.stage).toBe("asking");
    // During the interview a yes connects now and reads the past orders before the next question.
    expect(setupFocus(s).focus).toContain("A yes connects now, in this turn; then read their past orders with import_order_history before the next question.");
  });

  it("later moves on to who cooks", () => {
    const s = setupStatus(input({ answered: ["apps", "connectLater"] }, { named: ["zepto"], connected: [] }));
    expect(s.step.do).toBe("ask");
    expect(s.step.do === "ask" && s.step.ids).toContain("whoCooks");
    expect(setupStatus(input({ skipped: ["connectLater"] }, { named: ["zepto"], connected: [] })).step.do).toBe("ask");
  });

  it("named early skips which-apps", () => {
    const s = setupStatus(input({}, { named: ["zepto"], connected: [] }));
    expect(s.step.do).not.toBe("grocery_apps");
    expect(s.groceryAsk).toBeUndefined();
    expect(s.step).toEqual({ do: "connect_apps", apps: ["zepto"] });
  });

  it("connected skips both", () => {
    const s = setupStatus(input({}, { named: ["zepto"], connected: ["zepto"] }));
    expect(s.step.do).toBe("ask");
    expect(s.step.do === "ask" && s.step.ids).toContain("whoCooks");
  });

  it("no grocery step after the first plan's feedback", () => {
    const s = setupStatus(input({ firstPlan: { from: "2026-12-02", to: "2026-12-08" }, feedbackAt: "2026-12-01T11:00:00Z" }));
    expect(s.step.do).not.toBe("grocery_apps");
    expect(s.groceryAsk).toBeUndefined();
  });

  // C1 (final review): Flock reads the status many times a turn, so a read never keeps the question as sent; only the tell does.
  it("read, read, read, then tell: every read says send, and the question reaches the family once", async () => {
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet, quiet] }), now: () => NOW });
    for (let n = 0; n < 3; n++) {
      const read = await k.op("status");
      expect(read.focus).toContain(`word for word, as its own message: "${GROCERY_ASK}"`);
      // The Butler sends it without waiting for the family: the keeper wakes it once.
      expect(read.act_now).toBe(true);
      expect(k.planner.week.households.load().setup.grocery?.askedAt ?? null).toBeNull();
    }
    const first = await k.op("tell", { lines: [{ id: `${NOW.getTime() - 60_000}-a`, text: "hi", who: "Owner" }] });
    const second = await k.op("tell", { lines: [{ id: `${NOW.getTime() + 60_000}-b`, text: "ok", who: "Owner" }] });
    const sent = [first, second].filter((r) => String(r.message ?? "").includes(GROCERY_ASK));
    expect(sent.length).toBe(1);
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeTruthy();
    const after = await k.op("status");
    expect(after.focus).not.toContain(GROCERY_ASK);
    expect(after.act_now).toBeUndefined();
  });

  it("the Butler sent it from the status focus: the tell keeps it as sent and never appends it again", async () => {
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    await k.op("status");
    // Flock forwards the turn's lines at its end: the Butler's own question, word for word.
    const r = await k.op("tell", { chat: [{ id: `${NOW.getTime() - 60_000}-q`, who: "Butler", text: GROCERY_ASK }] });
    expect(String(r.message ?? "")).not.toContain(GROCERY_ASK);
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeTruthy();
    const read = await k.op("status");
    expect(read.focus).not.toContain(`"${GROCERY_ASK}"`);
    expect(read.act_now).toBeUndefined();
    // Their reply, whatever it says, answers it: who cooks follows.
    const again = await k.op("tell", { chat: [{ id: `${NOW.getTime() + 60_000}-r`, who: "Owner", text: "we don't order online" }] });
    expect(String(again.message ?? "")).not.toContain(GROCERY_ASK);
    expect((await k.op("status")).focus).toContain("(id whoCooks)");
  });

  it("the Butler's question and their reply in one tell: kept as sent, and the reply answers it", async () => {
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const r = await k.op("tell", { chat: [{ id: `${NOW.getTime() - 60_000}-q`, who: "Butler", text: GROCERY_ASK },
      { id: `${NOW.getTime() - 30_000}-r`, who: "Owner", text: "we don't order online" }] });
    expect(String(r.message ?? "")).not.toContain(GROCERY_ASK);
    expect(k.planner.week.households.load().setup.answered).toContain("apps");
    expect((await k.op("status")).focus).toContain("(id whoCooks)");
  });

  // I2: an app named in the very first tell, before set_shopping_apps saved it.
  it("an app named in the first tell skips the question; the connect offer still comes", async () => {
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet, quiet] }), now: () => NOW });
    const r = await k.op("tell", { lines: [{ id: `${NOW.getTime() - 60_000}-a`, text: "we order on Zepto", who: "Owner" }] });
    expect(String(r.message ?? "")).not.toContain(GROCERY_ASK);
    expect(r.focus).not.toContain(`"${GROCERY_ASK}"`);
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeTruthy();
    expect((await k.op("status")).focus).not.toContain(`"${GROCERY_ASK}"`);
    // Never asked later either.
    const later = await k.op("tell", { lines: [{ id: `${NOW.getTime() + 60_000}-b`, text: "ok", who: "Owner" }] });
    expect(String(later.message ?? "")).not.toContain(GROCERY_ASK);
    // The Butler saves the app: the one connect offer comes.
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [] });
    const offer = await k.op("status");
    expect(offer.focus).toContain("They order groceries on zepto, not connected yet.");
    expect(offer.focus).toContain("Offer once, in one short question, to connect them");
  });

  // N1 (re-review): a per-person Butler with its own name, `butler` not passed: its question reads as a family line, and the
  // question itself lists the apps. It confirms the send and answers nothing.
  it("the Butler's question under its own name, butler not set: kept as sent, apps not answered", async () => {
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const r = await k.op("tell", { lines: [{ id: `${NOW.getTime() - 60_000}-q`, text: GROCERY_ASK, who: "Family Butler" }] });
    expect(String(r.message ?? "")).not.toContain(GROCERY_ASK);
    const setup = k.planner.week.households.load().setup;
    expect(setup.grocery?.askedAt).toBeTruthy();
    expect(setup.answered).not.toContain("apps");
    expect((await k.op("status")).focus).toContain("The Meal Planner has already asked them which apps they order groceries on");
  });

  it("the send focus has the Butler pass its own name as butler", async () => {
    const k = await boot({ model: fakeModel({}), now: () => NOW });
    expect((await k.op("status")).focus).toContain("butler: your name");
  });

  // Minor (re-review): a food app is no grocery app.
  it("dinner on Zomato or Swiggy names no grocery app: the question still goes", async () => {
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const r = await k.op("tell", { lines: [{ id: `${NOW.getTime() - 60_000}-a`, text: "We order dinner on Zomato or Swiggy, sometimes Amazon", who: "Owner" }] });
    expect(String(r.message ?? "")).toContain(GROCERY_ASK);
    expect(k.planner.week.households.load().setup.answered).not.toContain("apps");
  });

  it("the focus has apps they name saved with set_shopping_apps before planner_tell", async () => {
    const k = await boot({ model: fakeModel({}), now: () => NOW });
    expect((await k.op("status")).focus).toContain("save the apps they name with set_shopping_apps first, then pass the reply to planner_tell");
  });

  // I1: once sent, the focus says only that it was asked, never that a tell carries it.
  it("once sent, the focus says the planner has already asked it and it is never asked again", () => {
    const f = setupFocus(setupStatus(input({ grocery: { askedAt: "2026-12-01T09:00:00Z" } }))).focus;
    expect(f).toContain("The Meal Planner has already asked them which apps they order groceries on");
    expect(f).toContain("never ask it again");
    expect(f).not.toContain("planner_tell's answer carries it");
    expect(f).not.toContain(GROCERY_ASK);
  });

  it("no interview focus both forbids the sign-in or the orders and says a yes connects now", () => {
    const zepto = { named: ["zepto"], connected: [] };
    const own = { do: "connect_own" as const, person: "self", name: "Asha", ask: "Want to connect your Zepto?", app: "zepto" };
    const statuses = [setupStatus(input()), setupStatus(input({ grocery: { askedAt: "2026-12-01T09:00:00Z" } })),
      setupStatus(input({ answered: ["apps"] }, zepto)),
      { ...setupStatus(input({ answered: ["apps"] }, zepto)), step: own }, { ...setupStatus(input({ answered: ["apps"] }, zepto)), step: { ...own, replied: true as const } },
      { ...setupStatus(input({ answered: ["apps"] }, zepto)), step: { ...own, app: "", name: "" } }];
    for (const st of statuses) {
      expect(st.stage).toBe("asking");
      const f = setupFocus(st).focus;
      expect(f).toContain("A yes connects now");
      expect(f).not.toMatch(/never start a sign-in|never read or import its orders|start no sign-in/i);
    }
  });
});

describe("any grocery app", () => {
  it("an app the planner does not know is set up by the Flock Assistant, naming the app only", async () => {
    const k = await boot({ now: () => NOW });
    const r = await k.op("set_shopping_apps", { main: "Example Pantry", connected: [] });
    expect(String(r.next)).toContain("set up Example Pantry and connect it");
    expect(String(r.next)).toContain("I'll set up Example Pantry. Sign in when I send the link.");
    expect(String(r.next)).not.toMatch(/zepto|-mcp|connector|skillId/i);
  });

  it("a known app's next is unchanged", async () => {
    const k = await boot({ now: () => NOW });
    const r = await k.op("set_shopping_apps", { main: "Zepto", connected: [] });
    expect(r.next).toBe(NAMED_ONLY);
  });

  it("the connect offer names an unknown app as the family wrote it", async () => {
    const k = await boot({ now: () => NOW });
    await k.op("set_shopping_apps", { main: "Example Greens", connected: [] });
    const focus = String((await k.op("status")).focus);
    expect(focus).toContain("They order groceries on Example Greens, not connected yet.");
    expect(focus).not.toContain("examplegreens");
  });
});
