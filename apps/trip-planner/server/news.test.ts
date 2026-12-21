// News for the family (news.ts): what the app worked out itself reaches the agent as facts, in a wake of the trip-news
// routine. The app words nothing and posts nothing itself (owner 2026-12-21).
import { describe, it, expect, spyOn } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import { ROUTINE_NOT_STARTED_CODE, ROUTINE_OFF_CODE } from "@flock/app-sdk";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { newsDesk, NEWS_MESSAGE, WAKE_DATA_MAX } from "./news";

type Answer = { ok: boolean; reason?: string; code?: string };
const AT = "2026-12-20T10:00:00.000Z", LOCAL = "2026-12-20 15:30";   // the trip's zone is India's unless set
const boot = async (answer: () => Answer | Promise<Answer> = () => ({ ok: true }), now: () => Date = () => new Date(AT)) => {
  const kit = await mountKit({ hono: new Hono(), env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-news-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const wakes: { routine: string; message: string; data: any }[] = [];
  const desk = newsDesk(kit, async (routine, message, data) => { wakes.push({ routine, message, data }); return answer(); }, now);
  return { desk, wakes, waiting: () => kit.db.select().from(schema.asks).all().filter((a: any) => a.key.startsWith("news:")).length };
};
const cancelled = { kind: "booking" as const, what: "cancelled", booking: "train on 25 Dec (16526 Bengaluru → Varkala)" };
const found = { kind: "search_done" as const, place: "Munnar", stays_found: 5, travel_options_found: 0 };

describe("news for the family", () => {
  it("wakes the agent once through trip-news with all of one call's news as facts, and keeps nothing", async () => {
    const t = await boot();
    await t.desk.tell(cancelled, found);
    expect(t.wakes).toEqual([{ routine: "trip-news", message: NEWS_MESSAGE, data: { news: [{ at: LOCAL, ...cancelled }, { at: LOCAL, ...found }] } }]);
    await t.desk.flush();
    expect(t.wakes).toHaveLength(1);
    expect(t.waiting()).toBe(0);
  });
  it("the message says what it is for and leaves whether, what and how to the agent; facts stay as given", () => {
    for (const s of ["It is for the people on the trip", "Whether to say anything, what and how is yours to decide", "names, dates, times and prices stay exactly as given", "reply exactly NOTHING_NEW", "Some of it may be old: say only what still matters", "get_route shows the trip as it is now"]) expect(NEWS_MESSAGE).toContain(s);
    expect(NEWS_MESSAGE).not.toMatch(/word for word|send the text/i);
    expect(NEWS_MESSAGE.length).toBeLessThan(4000);   // Flock's limit for a wake's message
  });
  it("a wake that was not taken, or threw, keeps the news for the next one", async () => {
    const answers: (() => Answer)[] = [() => ({ ok: false, code: ROUTINE_NOT_STARTED_CODE, reason: "not started" }), () => { throw new Error("down"); }, () => ({ ok: true })];
    const t = await boot(() => answers.shift()!());
    await t.desk.tell(cancelled);
    expect(t.waiting()).toBe(1);
    await t.desk.tell(found);
    expect(t.waiting()).toBe(2);
    await t.desk.flush();   // the daily run
    expect(t.wakes.at(-1)!.data.news.map((n: any) => n.kind)).toEqual(["booking", "search_done"]);
    expect(t.waiting()).toBe(0);
  });
  it("the routine off or paused: the news is kept, and handed over once it is on again", async () => {
    let off = true;
    const t = await boot(() => (off ? { ok: false, code: ROUTINE_OFF_CODE, reason: "off" } : { ok: true }));
    await t.desk.tell(cancelled);
    expect(t.waiting()).toBe(1);
    off = false;
    await t.desk.flush();   // the daily run
    expect(t.wakes.at(-1)!.data.news).toEqual([{ at: LOCAL, ...cancelled }]);
    expect(t.waiting()).toBe(0);
  });
  it("more news than one wake holds: bookings go first, then what fits; the rest in the next", async () => {
    let up = false;
    const t = await boot(() => ({ ok: up }));
    const long = (place: string) => ({ kind: "search_done" as const, place, notes: "x".repeat(8000) });
    await t.desk.tell(long("a"), long("b"), long("c"), { ...cancelled, notes: "x".repeat(8000) });
    up = true;
    t.wakes.length = 0;
    await t.desk.flush();
    expect(t.wakes.map((w) => w.data.news.map((n: any) => n.booking ?? n.place))).toEqual([[cancelled.booking, "a"]]);
    expect(JSON.stringify(t.wakes[0].data, null, 2).length).toBeLessThanOrEqual(WAKE_DATA_MAX);
    await t.desk.flush();   // the next news or the daily run
    expect(t.wakes[1].data.news.map((n: any) => n.place)).toEqual(["b", "c"]);
  });
  it("a piece too large for any wake is dropped and logged by id and size, never its text", async () => {
    const t = await boot();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await t.desk.tell({ kind: "booking", what: "added", booking: "secret".repeat(WAKE_DATA_MAX) }, cancelled);
      const lines = warn.mock.calls.map((c) => c.join(" "));
      expect(t.wakes.map((w) => w.data.news)).toEqual([[{ at: LOCAL, ...cancelled }]]);
      expect(t.waiting()).toBe(0);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\[news\] .*[0-9a-f-]{8,}.* \d{6} characters/);
      expect(lines[0]).not.toContain("secret");
    } finally { warn.mockRestore(); }
  });
  it("a booking cancelled or moved on its day of travel is still told the next morning, not a day later", async () => {
    for (const what of ["cancelled", "moved"]) for (const [morning, told] of [["2026-12-21T01:40:00.000Z", 1], ["2026-12-22T01:40:00.000Z", 0]] as const) {
      let up = false, now = AT;
      const t = await boot(() => ({ ok: up }), () => new Date(now));
      await t.desk.tell({ ...cancelled, what, last_day: "2026-12-20" });
      up = true; now = morning; t.wakes.length = 0;
      await t.desk.flush();   // the daily run, 07:10
      expect(t.wakes).toHaveLength(told);
      expect(t.waiting()).toBe(0);
    }
  });
  it("after a long time off, only what can still matter: no booking whose day has passed, no options or search over two days old", async () => {
    let off = true, now = "2026-12-01T10:00:00.000Z";
    const t = await boot(() => ({ ok: !off }), () => new Date(now));
    const added = (booking: string, last_day: string) => ({ kind: "booking" as const, what: "added", booking, last_day });
    const cancelledAhead = { ...cancelled, last_day: "2026-12-25" }, today = added("stay ending today", "2026-12-20");
    await t.desk.tell(added("a train long gone", "2026-12-05"), today, { ...cancelled, last_day: "2026-12-18" }, cancelledAhead, found, { kind: "options" });
    now = "2026-12-18T11:00:00.000Z";
    await t.desk.tell({ ...found, place: "Varkala" });
    off = false;
    now = AT;
    t.wakes.length = 0;
    await t.desk.flush();
    expect(t.wakes.map((w) => w.data.news.map((n: any) => n.booking ?? n.place))).toEqual([[today.booking, cancelledAhead.booking, "Varkala"]]);
    expect(t.waiting()).toBe(0);
  });
  it("news told while a wake is under way goes in the next one, never twice", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    let first = true;
    const t = await boot(async () => { if (first) { first = false; await gate; } return { ok: true }; });
    const a = t.desk.tell(cancelled);
    await Bun.sleep(1);
    const b = t.desk.tell(found);
    open();
    await Promise.all([a, b]);
    expect(t.wakes.map((w) => w.data.news.map((n: any) => n.kind))).toEqual([["booking"], ["search_done"]]);
  });
});
