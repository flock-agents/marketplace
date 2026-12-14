// The Google reads on the "read" job: the scheduled hours, the light re-read, the daily cap, and the job re-armed for
// the next read after each run.
import { describe, test, expect, beforeEach, setSystemTime, afterEach } from "bun:test";
import { mkdtempSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { fakeJobs } from "./fake-jobs";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-reads-"));
const S = await import("../store");
const { runReads, nextReadAt, readJob } = await import("../reads");
const { DAILY_SCRAPE_CAP } = await import("../sync");

const MIN = 60_000, HOUR = 60 * MIN;
const at = (h: number, m = 0, day = 5) => new Date(2026, 9, day, h, m);
let J = fakeJobs();
function platform(scrape: () => any = () => ok({ ok: true, events: [] })) {
  let scrapes = 0;
  const ctx = { configured: true, pairedAgent: { id: "pa", name: "PA" }, jobs: J.api,
    tasks: { publish: async () => ok(undefined), withdraw: async () => ok(undefined) },
    connectors: { exec: async () => { scrapes++; return scrape(); } },
    memory: { eventFacts: async () => ok({ facts: [{ id: 7, content: "Passport renewal appointment.", kind: "event", dateRole: "appointment", when: null, validFrom: null, validUntil: null, salience: 0.8, domain: null, sourceLink: null, entityIds: [], recordedAt: "2026-10-04T00:00:00.000Z", eventDate: "2026-10-20", eventTime: null, accountId: null }], snapshot: true }) },
  } as unknown as PlatformContext;
  return { ctx, scrapes: () => scrapes };
}
const done = () => { S.markInitStarted("acct"); S.markInitFinished("acct", "done"); };

beforeEach(() => {
  J = fakeJobs();
  for (const t of ["events", "cursors", "init_state"]) S._db.exec(`DELETE FROM ${t}`);
});
afterEach(() => setSystemTime());

describe("runReads", () => {
  test("reads on the scheduled hours, not in between when the last read is fresh", async () => {
    done();
    const p = platform();
    await runReads(p.ctx, at(6, 0));  expect(p.scrapes()).toBe(1);
    await runReads(p.ctx, at(7, 0));  expect(p.scrapes()).toBe(1);
    S.setCursor("last_sync:acct", String(at(12, 0).getTime())); S.setCursor("last_attempt:acct", String(at(12, 0).getTime()));
    await runReads(p.ctx, at(13, 0)); expect(p.scrapes()).toBe(2);
  });
  test("a light read goes in waking hours only when the last read is over 2 h old", async () => {
    done();
    const p = platform();
    S.setCursor("last_sync:acct", String(at(20, 0).getTime()));
    await runReads(p.ctx, at(23, 0)); expect(p.scrapes()).toBe(0);
    S.setCursor("last_sync:acct", String(at(10, 0).getTime() - 30 * MIN));
    await runReads(p.ctx, at(10, 0)); expect(p.scrapes()).toBe(0);
    S.setCursor("last_sync:acct", String(at(10, 0).getTime() - 3 * HOUR));
    await runReads(p.ctx, at(10, 0)); expect(p.scrapes()).toBe(1);
    await runReads(p.ctx, at(10, 0)); expect(p.scrapes()).toBe(1);
  });
  test("a first read that has not landed is left to its retry", async () => {
    S.markInitStarted("acct"); S.markInitFinished("acct", "failed", "Could not read your calendar yet");
    const p = platform();
    await runReads(p.ctx, at(6, 7));
    expect(p.scrapes()).toBe(0);
    expect(S.listInit()[0]).toMatchObject({ outcome: "failed" });
  });
  test("withdraws an older build's fact row once its fact leaves the snapshot, and keeps one still in it", async () => {
    S.upsertFactEvent({ accountId: "", factId: 7, title: "Passport renewal appointment", localDate: "2026-10-20", startAt: null, sourceLink: null }, 1);
    S.upsertFactEvent({ accountId: "", factId: 26, title: "Hotel booking at PADDLE CULT Varkala", localDate: "2026-10-26", startAt: null, sourceLink: null }, 1);
    await runReads(platform().ctx, at(10, 0));
    expect(S.listFactEvents().map((e) => e.eventKey)).toEqual(["fact:7"]);
  });
});

describe("nextReadAt", () => {
  test("with no account read yet: the next scheduled hour", () => {
    expect(nextReadAt(at(5, 0)).valueOf()).toBe(at(6, 0).getTime());
    expect(nextReadAt(at(6, 0)).valueOf()).toBe(at(13, 0).getTime());
    expect(nextReadAt(at(14, 0)).valueOf()).toBe(at(6, 0, 6).getTime());
  });
  test("the light read: just over 2 h after the last read, in waking hours, sooner than the scheduled hour", () => {
    done();
    S.setCursor("last_sync:acct", String(at(8, 0).getTime()));
    expect(nextReadAt(at(8, 0))).toBe(at(10, 1).getTime());
    S.setCursor("last_sync:acct", String(at(19, 30).getTime()));
    expect(nextReadAt(at(19, 30))).toBe(at(6, 0, 6).getTime());
    S.setCursor("last_sync:acct", String(at(3, 0).getTime()));
    expect(nextReadAt(at(3, 0))).toBe(at(6, 0).getTime());
  });
  test("a spent daily cap waits for tomorrow", () => {
    done();
    S.setCursor("last_sync:acct", String(at(14, 0).getTime()));
    S.setCursor("scrapes:acct:2026-10-05", String(DAILY_SCRAPE_CAP));
    expect(nextReadAt(at(14, 0))).toBe(at(6, 0, 6).getTime());
  });
});

describe("the read job", () => {
  test("its run reads what is due and arms the job again for the next read", async () => {
    done();
    setSystemTime(at(13, 0));
    const p = platform();
    await readJob({ platform: p.ctx } as RoutineContext);
    expect(p.scrapes()).toBe(1);
    expect(J.jobs.get("read")).toMatchObject({ handler: "read" });
    expect(J.atOf("read")).toBe(at(15, 1).getTime());
  });
  test("a busy account is asked again no sooner than 30 minutes on, never every wake", async () => {
    done();
    setSystemTime(at(10, 0));
    S.setCursor("last_sync:acct", String(at(7, 0).getTime()));
    const p = platform(() => ({ ok: false, reason: "guard_busy" }));
    await readJob({ platform: p.ctx } as RoutineContext);
    expect(p.scrapes()).toBe(1);
    expect(J.atOf("read")).toBe(at(10, 30).getTime());
  });
});

describe("a missed scheduled read and a refused schedule", () => {
  test("a start at 06:30 still gets the 06:00 read now; a run whose scheduled read failed asks again no sooner than 30 minutes on", async () => {
    done();
    S.setCursor("last_sync:acct", String(at(13, 0, 4).getTime()));
    expect(nextReadAt(at(6, 30))).toBe(at(6, 30).getTime());
    setSystemTime(at(6, 0));
    const p = platform(() => ({ ok: false, reason: "timeout" }));
    await readJob({ platform: p.ctx } as RoutineContext);
    expect(p.scrapes()).toBe(1);
    expect(J.atOf("read")).toBe(at(6, 30).getTime());
  });
  test("the read job survives the end of the run that re-armed it", async () => {
    done();
    setSystemTime(at(13, 0));
    await J.api.schedule("read", { handler: "read", at: at(13, 0).toISOString() });
    const item = J.deliver("read");
    await readJob({ platform: platform().ctx } as RoutineContext);
    J.endRun(item);
    expect(J.atOf("read")).toBe(at(15, 1).getTime());
  });
  test("a refused schedule is asked for again 15 minutes on", async () => {
    setSystemTime(at(9, 0));
    const p = platform();
    const real = J.api.schedule;
    let first = true;
    J.api.schedule = async (key: string, job: any) => { if (first) { first = false; return { ok: false, reason: "too many jobs" } as any; } return real(key, job); };
    const { armReadJob } = await import("../reads");
    await armReadJob(p.ctx, at(9, 0));
    expect(J.atOf("read")).toBe(at(9, 15).getTime());
  });
});
