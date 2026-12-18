// Live run 12 (fix round 9, item 7): the 7 pm reminder ran during a re-plan and sent tomorrow's meals from before the change. The
// reminder waits for the plan update in flight (the cycle's idle), then reads the plan.
import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { boot } from "./testkit";
import { mountReminderRoutes } from "./reminder";

describe("the reminder waits for a plan update in flight", () => {
  it("reads tomorrow's meals after the re-plan, not before", async () => {
    const NOW = new Date("2026-12-02T19:00:00");
    const k = await boot({ now: () => NOW });
    k.planner.week.plans.save([{ date: "2026-12-03", meal: "Lunch", status: "cook", dishes: ["Old dal"], plates: [] }], "app");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const hono = new Hono();
    mountReminderRoutes(hono, k.kit.db, k.kit.emitChange, { week: k.planner.week, now: () => NOW, idle: () => gate });
    const sent = hono.request("/api/reminders/evening", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    // The re-plan lands 50 ms later, while the reminder waits.
    setTimeout(() => {
      k.planner.week.plans.save([{ date: "2026-12-03", meal: "Lunch", status: "cook", dishes: ["New paneer curry"], plates: [] }], "app");
      release();
    }, 50);
    const body = JSON.stringify(await (await sent).json());
    expect(body).toContain("New paneer curry");
    expect(body).not.toContain("Old dal");
  });
});

// Review R9-3: a reminder can now wait for minutes, so a routine whose tool call timed out may call it again while the first still
// waits. The same reminder (which, date) asked again while it is built, or just after, is built once: the second call gets the
// first one's answer, and nothing is filled, scheduled or emitted twice. Asked again once it is done, it is built afresh.
describe("the reminder is built once when asked again", () => {
  const run = async (calls: number) => {
    const NOW = new Date("2026-12-02T19:00:00");
    const k = await boot({ now: () => NOW });
    k.planner.week.plans.save([{ date: "2026-12-03", meal: "Lunch", status: "cook", dishes: ["Toor dal"], plates: [] }], "app");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let emits = 0, schedules = 0, reads = 0;
    const plans = k.planner.week.plans;
    const week = { ...k.planner.week, plans: { ...plans, list: (...a: Parameters<typeof plans.list>) => { reads++; return plans.list(...a); } } };
    const emit = ((...a: Parameters<typeof k.kit.emitChange>) => { emits++; return k.kit.emitChange(...a); }) as typeof k.kit.emitChange;
    const hono = new Hono();
    mountReminderRoutes(hono, k.kit.db, emit, { week, now: () => NOW, idle: () => gate, schedule: () => { schedules++; } });
    const ask = () => hono.request("/api/reminders/evening", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: "2026-12-02" }) });
    const first = ask();
    const again = Array.from({ length: calls - 1 }, () => ask());
    setTimeout(release, 20);
    const bodies = await Promise.all([first, ...again].map(async (r) => JSON.stringify(await (await r).json())));
    return { bodies, emits, schedules, reads };
  };
  it("a call while it waits gets the first answer; the work is done once", async () => {
    const once = await run(1), thrice = await run(2);
    expect(new Set(thrice.bodies).size).toBe(1);
    expect(thrice.bodies[0]).toBe(once.bodies[0]);
    expect(thrice.emits).toBe(once.emits);
    expect(thrice.schedules).toBe(once.schedules);
    // The plan is read by one build only.
    expect(once.reads).toBeGreaterThan(0);
    expect(thrice.reads).toBe(once.reads);
  });
});
