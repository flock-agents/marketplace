// The app's jobs with Flock, the older version's cleared, and no clock of the app's own.
import { describe, test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { fakeJobs } from "./fake-jobs";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-jobs-"));
const S = await import("../store");
const { eventsSavedJob, calendarDeskJobs, registerJobs } = await import("../jobs");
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

describe("jobs", () => {
  test("registering clears the prep and plan jobs an older version left, and keeps the rest", async () => {
    const at = new Date().toISOString();
    for (const key of ["prep:ab12", "prep:cd34", "plan", "init-retry:acct"]) await J.api.schedule(key, { handler: "x", at });
    await registerJobs(platform().ctx, new Date());
    expect([...J.jobs.keys()].sort()).toEqual(["init-retry:acct", "read"]);
  });
  test("saved events wake nobody", async () => {
    S.upsertFlockEvent({ title: "Passport renewal appointment", localDate: ymd(new Date(Date.now() + 5 * 24 * HOUR)), refs: ["test:7"] }, 1);
    const p = platform();
    await eventsSavedJob({ platform: p.ctx } as RoutineContext);
    expect(p.intents).toEqual([]);
  });
  test("every handler the app registers has a job handler", () => {
    expect(Object.keys(calendarDeskJobs).sort()).toEqual(["accountRemoved", "eventsSaved", "initRetry", "move", "read"]);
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

const { accountRemovedJob } = await import("../jobs");
const { moveAndFollowUp, MOVE_JOB_KEY } = await import("../move-job");
const C = await import("../central");
const soon = () => ymd(new Date(Date.now() + 5 * 24 * HOUR));

describe("account.removed", () => {
  test("a calendar account's retry and first-read record go; another skill's account is left alone", async () => {
    S._db.exec("DELETE FROM init_state");
    S.markInitStarted("acct"); S.markInitStarted("acct2");
    const p = platform();
    await J.api.schedule("init-retry:acct", { handler: "initRetry", at: new Date().toISOString() });
    const removed = (skillId: string) => accountRemovedJob({ platform: p.ctx } as RoutineContext, { kind: "event", event: "account.removed", handler: "accountRemoved", payloads: [{ skillId, accountId: "acct" }], overflow: false });
    await removed("gmail");
    expect(S.listInit().map((r) => r.accountId).sort()).toEqual(["acct", "acct2"]);
    await removed("google-calendar");
    expect(S.listInit().map((r) => r.accountId)).toEqual(["acct2"]);
    expect(J.jobs.has("init-retry:acct")).toBe(false);
    S._db.exec("DELETE FROM init_state");
  });
});

describe("the move into Flock's event store", () => {
  function storePlatform(put: () => unknown) {
    const p = platform();
    (p.ctx as any).events = { put: async () => put(), cancel: async () => ok({ id: null, result: "not_found" }), prepInCore: async () => false, adoptSteps: async () => ok({ adopted: 0 }) };
    return p;
  }
  test("an unfinished move arms the move job on a doubling wait; a finished one arms nothing more", async () => {
    S._db.exec("DELETE FROM store_pushed");
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const t0 = new Date();
    await moveAndFollowUp(storePlatform(() => ({ ok: false, code: "unavailable" })).ctx, t0);
    expect(J.atOf(MOVE_JOB_KEY)).toBe(t0.getTime() + 10 * 60_000);
    const t1 = new Date(t0.getTime() + 11 * 60_000);
    await moveAndFollowUp(storePlatform(() => ({ ok: false, code: "unavailable" })).ctx, t1);
    expect(J.atOf(MOVE_JOB_KEY)).toBe(t1.getTime() + 20 * 60_000);
    J.jobs.clear();
    const t2 = new Date(t1.getTime() + 21 * 60_000);
    await moveAndFollowUp(storePlatform(() => ok({ id: "evx_1", created: true, merged: false })).ctx, t2);
    expect(S.getCursor("store_moved")).toBe("done");
    expect(J.jobs.has(MOVE_JOB_KEY)).toBe(false);
  });
  test("steps handed over before prep moved into Flock are handed over again on the next saved event", async () => {
    S._db.exec("DELETE FROM store_pushed");
    C._resetForTesting();
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const p = storePlatform(() => ok({ id: "evx_1", created: true, merged: false }));
    await moveAndFollowUp(p.ctx, new Date());
    expect(S.getCursor("store_steps_adopted")).toBe("start");
    C._resetForTesting();
    (p.ctx as any).events.prepInCore = async () => true;
    await eventsSavedJob({ platform: p.ctx } as RoutineContext);
    expect(S.getCursor("store_steps_adopted")).toBe("core");
  });
});
