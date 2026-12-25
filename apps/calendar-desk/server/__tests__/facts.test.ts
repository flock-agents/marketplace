import { describe, test, expect, beforeEach } from "bun:test";
import { mkdtempSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext } from "@flock/app-sdk";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-facts-"));
const S = await import("../store");
const F = await import("../facts");
beforeEach(() => { for (const t of ["events", "event_notes", "preps", "cursors", "init_state"]) S._db.exec(`DELETE FROM ${t}`); });
const fact = (over: any = {}) => ({ id: 1, content: "Flight 6E-512 BLR to MAA departs 06:10.", kind: "event", dateRole: "travel", when: null, validFrom: null, validUntil: null, salience: 0.8, domain: null, sourceLink: null, entityIds: [], recordedAt: "2026-10-04T00:00:00.000Z", eventDate: "2026-10-08", eventTime: null, accountId: null, ...over });
function platform(answer: () => any): PlatformContext {
  return { appId: "calendar-desk", configured: true, memory: { eventFacts: async () => answer() } } as unknown as PlatformContext;
}

describe("withdrawFactEvents (2.2.1)", () => {
  const stored = (...ids: number[]) => {
    for (const id of ids) S.upsertFactEvent({ accountId: "", factId: id, title: `Fact ${id} event`, localDate: "2026-10-1" + id, startAt: null, sourceLink: null }, 1);
  };
  test("a stored fact row whose fact left the snapshot (a group took its event) is withdrawn; the others stay; nothing is made", async () => {
    stored(1, 2);
    const r = await F.withdrawFactEvents(platform(() => ok({ facts: [fact({ id: 2, content: "Fact 2 event.", eventDate: "2026-10-12" }), fact({ id: 3, content: "New fact.", eventDate: "2026-10-13" })], snapshot: true })));
    expect(r).toMatchObject({ ok: true, withdrawn: 1 });
    expect(S.listFactEvents().map((e) => e.eventKey)).toEqual(["fact:2"]);
  });
  test("a failed snapshot or an older platform withdraws nothing", async () => {
    stored(1);
    expect(await F.withdrawFactEvents(platform(() => ({ ok: false, reason: "memory unavailable" })))).toMatchObject({ ok: false, withdrawn: 0 });
    expect(await F.withdrawFactEvents({ memory: {} } as unknown as PlatformContext)).toMatchObject({ ok: false, reason: "eventFacts unsupported" });
    expect(S.listFactEvents()).toHaveLength(1);
  });
  test("no stored fact rows: the snapshot is not read", async () => {
    let read = 0;
    expect(await F.withdrawFactEvents(platform(() => { read++; return ok({ facts: [], snapshot: true }); }))).toMatchObject({ ok: true, withdrawn: 0 });
    expect(read).toBe(0);
  });
});
