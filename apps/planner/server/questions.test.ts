// The planner's own questions (review of #195): at most one in a message, and asked only once the agent says it asked it.
// Today is Monday 23 Nov 2026, 9:00; Tuesday's lunch is planned.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { QUESTION_IDS } from "./questions";
import { emptyHousehold, emptySetup } from "./core/householdStore";
import type { ModelCall } from "./model";
import { fakeModel } from "./core/fakeModel.fixture";
import { GROCERY_ASKED } from "./setupFocus";

const TUE = "2026-11-24", NOW = new Date(2026, 10, 23, 9);

/** A finished home with every question of the planner's own still to ask but the grocery one. */
const home = async (now: () => Date = () => NOW, model?: ModelCall) => {
  const k = await boot({ now, ...(model ? { model } : {}) });
  k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), doneAt: "2026-11-01T00:00:00.000Z", grocery: { refillAskDue: true } } }, "t");
  await k.op("import_order_history", { app: "zepto", orders: ["2026-11-15", "2026-11-17", "2026-11-19", "2026-11-21"].map((date, n) => ({ date, order_ref: `Z${n}`, items: [{ item: "milk", pack: "1 l" }] })) });
  k.plan([{ date: TUE, slot: "Lunch", dishes: [{ name: "dal" }] }]);
  const ids = async (date = TUE): Promise<string[]> => ((await k.op("get_reminder", { which: "morning", date })).facts.open_questions ?? []).map((q: any) => q.id);
  return Object.assign(k, { ids, state: () => JSON.stringify([k.planner.week.households.load().setup, k.rows("house")[0].time_asked_at]) });
};

describe("the planner's open questions", () => {
  it("one a message, the most useful first, each again until the agent says it asked it, then the next", async () => {
    const k = await home();
    for (const id of ["refill_reminders", "connect_app", "message_time"]) {
      expect(await k.ids()).toEqual([id]);
      expect(await k.ids()).toEqual([id]);
      expect(await k.op("question_asked", { id })).toEqual({ ok: true, id });
    }
    expect(await k.ids()).toEqual([]);
  });
  it("giving a question keeps only the morning it was given, never that it was asked", async () => {
    const k = await home();
    const before = k.planner.week.households.load().setup;
    await k.ids(); await k.ids();
    const { given, ...after } = k.planner.week.households.load().setup;
    expect(after).toEqual(before);
    expect(given!.refill_reminders.days).toEqual(["2026-11-23"]);
  });
  it("said twice, the first time stands", async () => {
    const k = await home();
    await k.op("question_asked", { id: "message_time" });
    const once = k.state();
    await k.op("question_asked", { id: "message_time" });
    expect(k.state()).toBe(once);
  });
  it("a question the planner does not have is refused with the ones it has", async () => {
    const k = await home();
    const r = await k.op("question_asked", { id: "dinner" });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r)).toContain(QUESTION_IDS.join(", "));
  });
  it("given on two mornings and never marked, it is let go and the next one comes", async () => {
    let day = 23;
    const k = await home(() => new Date(2026, 10, day, 9));
    k.plan(["25", "26", "27", "28", "29", "30"].map((d) => ({ date: `2026-11-${d}`, slot: "Lunch", dishes: [{ name: "dal" }] })));
    const seen: string[][] = [];
    for (; day < 30; day++) seen.push(await k.ids(`2026-11-${day + 1}`));
    expect(seen).toEqual([["refill_reminders"], ["refill_reminders"], ["connect_app"], ["connect_app"], ["message_time"], ["message_time"], []]);
  });
  it("a question that was not given is refused and keeps nothing, so it can hold no other one back", async () => {
    const k = await home();
    for (const id of ["grocery_apps", "own_account", "connect_app"]) {
      const before = k.state();
      expect((await k.op("question_asked", { id })).status).toBe(400);
      expect(k.state()).toBe(before);
    }
    await k.ids(); await k.op("question_asked", { id: "refill_reminders" });
    expect(await k.ids()).toEqual(["connect_app"]);
  });
  it("a no passed to tell closes the question the assistant asked, though it never said so", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: ["connect_app"], skipped: [], saved: [], partly: [], plan_ok: false, question: null }] });
    const k = await home(undefined, model);
    await k.ids(); await k.op("question_asked", { id: "refill_reminders" });
    expect(await k.ids()).toEqual(["connect_app"]);
    await k.op("tell", { lines: [{ id: `${NOW.getTime() + 60_000}-q`, who: "Butler", text: "Shall I link the app you shop on?" }, { id: `${NOW.getTime() + 120_000}-a`, who: "Owner", text: "no" }] });
    expect(model.calls.find((c) => c.purpose === "read")!.user).toContain("- connect_app: whether to connect their grocery app");
    expect(await k.ids()).toEqual(["message_time"]);
    expect(k.planner.week.households.load().setup.answered).not.toContain("connect_app");
  });
  it("the read naming a question that was not given closes nothing", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: ["connect_app", "message_time", "own_account", "grocery_apps"], skipped: [], saved: [], partly: [], plan_ok: false, question: null }] });
    const k = await home(undefined, model);
    expect(await k.ids()).toEqual(["refill_reminders"]);
    await k.op("tell", { lines: [{ id: `${NOW.getTime() + 60_000}-a`, who: "Owner", text: "no" }] });
    const { setup } = k.planner.week.households.load();
    expect([setup.grocery?.reofferedAt, setup.grocery?.askedAt, k.rows("house")[0].time_asked_at, setup.answered]).toEqual([undefined, undefined, null, []]);
    await k.op("question_asked", { id: "refill_reminders" });
    expect(await k.ids()).toEqual(["connect_app"]);
  });
  it("what is said while a tell is being read is kept: a question asked, refill reminders on, a status read's marks", async () => {
    let started = (): void => {}, go = (): void => {};
    const reading = new Promise<void>((r) => { started = r; }), gate = new Promise<void>((r) => { go = r; });
    const quiet = { ok: true as const, model: "fake", json: { touches: [], answered: [], saved: [], plan_ok: false, question: null, needs: { upsert: [{ node: "household", text: "less oil", hard: false, said: { quote: "less oil please" } }] } } };
    const k = await home(undefined, (async (req: any) => { if (req.purpose !== "read") return { ok: false, code: "unavailable", message: "none" }; started(); await gate; return quiet; }) as never);
    await k.ids(); await k.op("question_asked", { id: "refill_reminders" }); await k.ids();
    const tell = k.op("tell", { lines: [{ id: `${NOW.getTime() - 60_000}-a`, who: "Owner", text: "less oil please" }] });
    await reading;
    // None of these waits for the read.
    expect((await k.op("question_asked", { id: "connect_app" })).ok).toBe(true);
    expect((await k.op("set_refill_reminders", { on: true })).ok).toBe(true);
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, setup: { ...cur.setup, handedOut: ["apps"], handedAt: { apps: NOW.toISOString() }, asks: { familyLunch: { n: 0, since: NOW.toISOString() } }, grocery: { ...cur.setup.grocery, declined: ["wife"] } } }, "person:x");
    go(); await tell;
    const { household, setup } = k.planner.week.households.load();
    expect(household.tree[0].needs.map((n) => n.text)).toEqual(["less oil"]);
    expect(setup.grocery).toMatchObject({ refill: true, reofferedAt: NOW.toISOString(), declined: ["wife"] });
    expect(setup.handedOut).toEqual(["apps"]);
    expect(setup.asks).toMatchObject({ familyLunch: { n: 0, since: NOW.toISOString() } });
  });
  it("the setup's word that groceries were asked about is only for a home where they were", async () => {
    const k = await home();
    expect((await k.op("status")).focus).not.toContain(GROCERY_ASKED);
  });
});
