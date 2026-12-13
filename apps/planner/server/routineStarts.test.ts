// When each routine is ready to start (routines/starts.ts), for three households, and the weekly plan's own guard.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { wantedStarts } from "./routines/starts";
import { weeklyPlan } from "./routines/weekly-plan";
import { routineEnv } from "./routines/ctx";
import { emptyHousehold, emptySetup } from "./core/householdStore";

const PLAN = { from: "2026-11-23", to: "2026-11-29" };
const planned = (k: Awaited<ReturnType<typeof boot>>) =>
  k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), firstPlan: PLAN } }, "t");

describe("wantedStarts", () => {
  it("an empty household starts nothing", async () => {
    const k = await boot();
    expect(wantedStarts({ db: k.kit.db })).toEqual({ "weekly-plan": false, "afternoon-reminder": false, "evening-reminder": false });
  });
  it("a connected grocery app alone starts only the evening reminder", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    expect(wantedStarts({ db: k.kit.db })).toEqual({ "weekly-plan": false, "afternoon-reminder": false, "evening-reminder": true });
  });
  it("a first plan alone starts the plan and both reminders", async () => {
    const k = await boot();
    planned(k);
    expect(wantedStarts({ db: k.kit.db })).toEqual({ "weekly-plan": true, "afternoon-reminder": true, "evening-reminder": true });
  });
});

describe("weekly plan guard", () => {
  it("weekly plan does nothing without a plan", async () => {
    const k = await boot();
    k.planner.week.households.save({ household: emptyHousehold(), setup: emptySetup() }, "t");
    let planCalls = 0;
    routineEnv.week = k.planner.week;
    routineEnv.cycle = { planRange: async () => { planCalls++; throw new Error("not used"); } } as any;
    const wakes: unknown[] = [];
    const ctx = { kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: null }, platform: {},
      wakeAgent: async (m: string) => { wakes.push(m); return { ok: true }; } };
    await weeklyPlan(ctx as any, new Date(2026, 10, 22, 11, 0));
    expect(wakes).toHaveLength(0);
    expect(planCalls).toBe(0);
    expect(k.rows("house")[0]?.plan_time ?? null).toBeNull();
  });
});
