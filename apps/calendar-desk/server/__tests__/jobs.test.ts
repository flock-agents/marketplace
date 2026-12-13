// The owner's switches, events.saved planning, and no clock of the app's own.
import { describe, test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { fakeJobs } from "./fake-jobs";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-jobs-"));
const S = await import("../store");
const { readRoutineState, storeRoutineState, storeEnabledRoutines } = await import("../routine-state");
const { eventsSavedJob, calendarDeskJobs } = await import("../jobs");
const { ymd } = await import("../events");

const HOUR = 3600_000;
let J = fakeJobs();
function platform() {
  const intents: any[] = [];
  const ctx = { configured: true, pairedAgent: { id: "pa", name: "PA" }, jobs: J.api,
    tasks: { publish: async () => ok(undefined), withdraw: async () => ok(undefined), list: async () => ok({ tasks: [] }) },
    agent: { intent: async (name: string, payload: any) => { intents.push({ name, payload }); return ok({ sessionId: "s", reused: false }); } },
    memory: { factsSince: async () => ok({ facts: [], nextSince: "" }), search: async () => ok({ facts: [] }) },
  } as unknown as PlatformContext;
  return { ctx, intents };
}

beforeEach(() => {
  J = fakeJobs();
  for (const t of ["events", "cursors", "planned", "plans", "plan_steps"]) S._db.exec(`DELETE FROM ${t}`);
});

describe("the owner's switches", () => {
  test("initialize's list is the whole answer: listed on, unlisted off", () => {
    storeRoutineState([{ id: "u", appRoutineId: "meeting-prep", trigger: { filter: { windowMinutes: 45 } } }]);
    storeEnabledRoutines(["event-planning"]);
    expect(readRoutineState()).toMatchObject({ prepEnabled: false, planEnabled: true, prepCfg: { windowMinutes: 45 } });
    storeEnabledRoutines(undefined);
    expect(readRoutineState()).toMatchObject({ prepEnabled: false, planEnabled: true });
  });
  test("a daily run naming a routine turns it on; one not heard of for a day and a half reads as off", () => {
    const t = Date.now();
    storeEnabledRoutines([], t);
    storeRoutineState([{ id: "u", appRoutineId: "meeting-prep", trigger: {} }], t);
    expect(readRoutineState(t + 30 * HOUR).prepEnabled).toBe(true);
    expect(readRoutineState(t + 41 * HOUR).prepEnabled).toBe(false);
  });
});

describe("events.saved", () => {
  test("plans through runPlanning when the owner has planning on, and not when off", async () => {
    S.upsertFlockEvent({ title: "Passport renewal appointment", localDate: ymd(new Date(Date.now() + 5 * 24 * HOUR)), refs: ["test:7"] }, 1);
    storeEnabledRoutines([]);
    const off = platform();
    await eventsSavedJob({ platform: off.ctx } as RoutineContext);
    expect(off.intents).toEqual([]);
    storeEnabledRoutines(["event-planning"]);
    const on = platform();
    await eventsSavedJob({ platform: on.ctx } as RoutineContext);
    expect(on.intents.map((i) => i.name)).toEqual(["plan_events"]);
    await eventsSavedJob({ platform: on.ctx } as RoutineContext);
    expect(on.intents).toHaveLength(1);   // runPlanning's guard: a young open plan blocks a second wake
  });
  test("every handler the app registers has a job handler", () => {
    expect(Object.keys(calendarDeskJobs).sort()).toEqual(["eventsSaved", "initRetry", "prep", "read"]);
  });
});

describe("no clock of the app's own", () => {
  test("the server starts no interval and no minute loop", () => {
    const dir = join(import.meta.dir, "..");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      expect(src).not.toMatch(/setInterval|startMinuteLoop/);
    }
  });
});
