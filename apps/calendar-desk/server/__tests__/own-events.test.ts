import { describe, test, expect, beforeEach } from "bun:test";
import { mkdtempSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext } from "@flock/app-sdk";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-own-"));
const S = await import("../store");
const P = await import("../planning-store");
const { ops } = await import("../ops");
const { calendarDeskHooks } = await import("../lifecycle");

const ctx = { platform: { configured: true } as unknown as PlatformContext, agentId: "pa" };
const call = (name: string, p: Record<string, unknown>): Promise<any> => ops[name]!(p, ctx as any) as any;
beforeEach(() => { for (const t of ["events", "event_notes", "cursors", "planned"]) S._db.exec(`DELETE FROM ${t}`); });
const flockRows = () => S._db.query("SELECT * FROM events WHERE source = 'flock'").all() as any[];

describe("the PA's own events", () => {
  test("add_event then list_upcoming shows it with source flock", async () => {
    const r = await call("add_event", { title: "Dentist", date: "2099-10-10", time: "09:30", refs: ["mail:abc"] });
    expect(r).toMatchObject({ ok: true, result: "inserted" });
    expect(r.eventKey).toMatch(/^flock:[0-9a-f-]{36}$/);
    const l = await call("list_upcoming", { days: 36500 });
    expect(l.items).toEqual([expect.objectContaining({ eventKey: r.eventKey, source: "flock", title: "Dentist", time: "09:30", status: null, private: false, refs: ["mail:abc"] })]);
  });
  test("update_event by ref changes the row, never adds one", async () => {
    await call("add_event", { title: "Dentist", date: "2099-10-10", time: "09:30", refs: ["mail:abc"] });
    const r = await call("update_event", { ref: "mail:abc", date: "2099-10-12", location: "Clinic" });
    expect(r.result).toBe("updated");
    const rows = flockRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: "Dentist", local_date: "2099-10-12", location: "Clinic" });
    expect(S.getEvent("", r.eventKey)!.startAt).toBe(new Date(2099, 9, 12, 9, 30).getTime()); // the time of day survives a move
  });
  test("update_event by eventKey works, and a cancelled event stays cancelled unless status:null is sent", async () => {
    const a = await call("add_event", { title: "Dentist", date: "2099-10-10", refs: ["mail:1"] });
    await call("cancel_event", { eventKey: a.eventKey });
    expect(await call("update_event", { eventKey: a.eventKey, title: "Dentist (moved)" })).toMatchObject({ result: "updated", eventKey: a.eventKey });
    expect(S.getEvent("", a.eventKey)).toMatchObject({ title: "Dentist (moved)", status: "cancelled" });
    await call("update_event", { eventKey: a.eventKey, status: null });
    expect(S.getEvent("", a.eventKey)!.status).toBeNull();
  });
  test("update_event refuses a ref another own event already holds", async () => {
    await call("add_event", { title: "A", date: "2099-10-10", refs: ["mail:1"] });
    const b = await call("add_event", { title: "B", date: "2099-10-11", refs: ["mail:2"] });
    expect(await call("update_event", { eventKey: b.eventKey, refs: ["mail:1"] })).toMatchObject({ code: "REF_HELD", status: 409 });
    expect(S.getEvent("", b.eventKey)!.refs).toEqual(["mail:2"]);
  });
  test("update_event refuses an event that is not the PA's own", async () => {
    expect(await call("update_event", { ref: "nope", title: "x" })).toMatchObject({ code: "NOT_FOUND", status: 404 });
    S.upsertFactEvent({ accountId: "a", factId: 1, title: "f", localDate: "2099-10-10", startAt: null, sourceLink: null }, 1);
    expect(await call("update_event", { eventKey: "fact:1", title: "x" })).toMatchObject({ code: "NOT_FOUND" });
  });
  test("add_event with a ref already held updates instead", async () => {
    const a = await call("add_event", { title: "Table for four", date: "2099-10-10", refs: ["mail:1"] });
    const b = await call("add_event", { title: "Table for five", date: "2099-10-10", refs: ["mail:1", "chat:9"] });
    expect(b).toMatchObject({ result: "updated", eventKey: a.eventKey });
    expect(flockRows()).toHaveLength(1);
    expect(S.getEvent("", a.eventKey)).toMatchObject({ title: "Table for five", refs: ["mail:1", "chat:9"] });
  });
  test("a similar title with no shared ref is a new row (no fuzzy matching)", async () => {
    await call("add_event", { title: "Dentist", date: "2099-10-10", refs: ["mail:1"] });
    expect((await call("add_event", { title: "Dentist", date: "2099-10-10", refs: ["mail:2"] })).result).toBe("inserted");
    expect(flockRows()).toHaveLength(2);
  });
  test("cancel_event keeps the row with status cancelled, and the planner drops it", async () => {
    const a = await call("add_event", { title: "Dentist", date: "2099-10-10", refs: ["mail:1"] });
    expect(await call("cancel_event", { ref: "mail:1" })).toMatchObject({ ok: true, eventKey: a.eventKey, status: "cancelled" });
    expect(flockRows()).toHaveLength(1);
    expect((await call("list_upcoming", { days: 36500 })).items[0]).toMatchObject({ eventKey: a.eventKey, status: "cancelled" });
    expect(P.eventsToPlan(new Date(2099, 9, 1)).map((e) => e.eventKey)).toEqual([]);
    expect(await call("cancel_event", { eventKey: "flock:missing" })).toMatchObject({ code: "NOT_FOUND" });
  });
  test("set_private then list_private returns it with refs; cancelled and past ones drop out", async () => {
    const a = await call("add_event", { title: "Surprise party", date: "2099-10-10", refs: ["chat:7", "mail:7"] });
    await call("add_event", { title: "Public lunch", date: "2099-10-10", refs: ["mail:8"] });
    const gone = await call("add_event", { title: "Old secret", date: "2000-01-01", refs: ["mail:9"] });
    await call("set_private", { eventKey: gone.eventKey, private: true });
    expect(await call("set_private", { eventKey: a.eventKey, private: true })).toMatchObject({ ok: true, private: true });
    expect(await call("list_private", {})).toEqual({ events: [{ title: "Surprise party", date: "2099-10-10", refs: ["chat:7", "mail:7"] }] });
    await call("cancel_event", { eventKey: a.eventKey });
    expect(await call("list_private", {})).toEqual({ events: [] });
    expect(await call("set_private", { eventKey: "flock:missing", private: true })).toMatchObject({ code: "NOT_FOUND" });
  });
  test("bad input is refused", async () => {
    expect(await call("add_event", { title: "x" })).toMatchObject({ code: "BAD_EVENT" });
    expect(await call("add_event", { title: "x", date: "2099-02-31" })).toMatchObject({ code: "BAD_EVENT" });
    expect(await call("add_event", { title: "x", date: "2099-10-10", time: "9am" })).toMatchObject({ code: "BAD_EVENT" });
  });
  test("eventsToPlan picks up flock events", async () => {
    const a = await call("add_event", { title: "Dentist", date: "2099-10-10", refs: ["mail:1"] });
    expect(P.eventsToPlan(new Date(2099, 9, 1))).toEqual([expect.objectContaining({ eventKey: a.eventKey, source: "flock", change: "new" })]);
  });
});

describe("fact events are no longer synced", () => {
  const fact = { id: 7, content: "Passport renewal appointment.", kind: "event", dateRole: "appointment", when: null, validFrom: null, validUntil: null, salience: 0.8, domain: null, sourceLink: null, entityIds: [], recordedAt: "2026-10-04T00:00:00.000Z", eventDate: "2026-10-20", eventTime: null, accountId: null };
  const platform = () => ({ configured: true, appId: "calendar-desk", connectors: { exec: async () => ok({ ok: true, events: [] }) }, memory: { eventFacts: async () => ok({ facts: [fact], snapshot: true }), factsSince: async () => ok({ facts: [], nextSince: "" }), search: async () => ok({ facts: [] }) }, intents: { publish: async () => ok(undefined) } }) as unknown as PlatformContext;
  test("tick no longer creates fact events", async () => {
    await calendarDeskHooks.tick!({ readRoutines: [], platform: platform(), now: () => new Date(2026, 9, 5, 10, 0) } as any);
    expect(S.listFactEvents()).toHaveLength(0);
  });
  test("refresh_calendar no longer reports or syncs facts", async () => {
    const r: any = await ops.refresh_calendar!({}, { platform: platform(), agentId: "pa" } as any);
    expect(r.facts).toBeUndefined();
    expect(S.listFactEvents()).toHaveLength(0);
  });
  test("existing fact rows still list until their date passes, and are never withdrawn", async () => {
    S.upsertFactEvent({ accountId: "a", factId: 5, title: "Passport", localDate: "2099-10-10", startAt: null, sourceLink: null }, 1);
    S.upsertFactEvent({ accountId: "a", factId: 6, title: "Old", localDate: "2000-01-01", startAt: null, sourceLink: null }, 1);
    await calendarDeskHooks.tick!({ readRoutines: [], platform: platform(), now: () => new Date(2026, 9, 5, 10, 0) } as any);
    expect((await call("list_upcoming", { days: 36500 })).items.map((i: any) => [i.eventKey, i.source])).toEqual([["fact:5", "fact"]]);
    expect(S.listFactEvents()).toHaveLength(2);
  });
});
