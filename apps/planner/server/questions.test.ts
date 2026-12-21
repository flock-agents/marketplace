// The planner's own questions (review of #195): at most one in a message, and asked only once the agent says it asked it.
// Today is Monday 23 Nov 2026, 9:00; Tuesday's lunch is planned.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { QUESTION_IDS } from "./questions";
import { emptyHousehold, emptySetup } from "./core/householdStore";
import { GROCERY_ASKED } from "./setupFocus";

const TUE = "2026-11-24", NOW = new Date(2026, 10, 23, 9);

/** A finished home with every question of the planner's own still to ask but the grocery one. */
const home = async () => {
  const k = await boot({ now: () => NOW });
  k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), doneAt: "2026-11-01T00:00:00.000Z", grocery: { refillAskDue: true } } }, "t");
  await k.op("import_order_history", { app: "zepto", orders: ["2026-11-15", "2026-11-17", "2026-11-19", "2026-11-21"].map((date, n) => ({ date, order_ref: `Z${n}`, items: [{ item: "milk", pack: "1 l" }] })) });
  k.plan([{ date: TUE, slot: "Lunch", dishes: [{ name: "dal" }] }]);
  const ids = async (): Promise<string[]> => ((await k.op("get_reminder", { which: "morning", date: TUE })).facts.open_questions ?? []).map((q: any) => q.id);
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
  it("giving a question keeps nothing, so nothing can be read as its answer", async () => {
    const k = await home();
    const before = k.state();
    await k.ids();
    expect(k.state()).toBe(before);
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
  it("the setup's word that groceries were asked about is only for a home where they were", async () => {
    const k = await home();
    expect((await k.op("status")).focus).not.toContain(GROCERY_ASKED);
  });
});
