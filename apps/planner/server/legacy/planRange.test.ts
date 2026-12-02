// make_plan from a date (planRange.ts): some days planned, across a Monday when the range crosses one, the family's own picks
// kept unless keep_edited is false, and the whole-week call as before. No model: NO_MODEL, so ingredients stay empty.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { weekChunks } from "./planRange";
import { markConfirmed } from "./setupRanges";
import { joinPlanTexts, rangeTitle, SETUP_SWAP_LINE } from "./messages";
import { commit, listSlotDays } from "./slotStore";
import { fixtureWrite } from "./route/savePoint";
const { saveSlotDay } = fixtureWrite;

const SAT = "2026-11-28", SUN = "2026-11-29", MON = "2026-11-30";
const now = () => new Date(2026, 10, 28, 11, 0);
const dates = (k: { kit: any }) => [...new Set(listSlotDays(k.kit.db).map((d) => d.date))].sort();
const DISHES: Record<string, string[]> = { Lunch: ["Dal tadka", "Aloo gobi", "Bhindi sabzi", "Rajma", "Chole"], Dinner: ["Palak paneer", "Aloo matar", "Mix veg", "Kadhi", "Baingan bharta"] };

async function household() {
  const k = await boot({ now });
  await k.op("set_person", { name: "Asha", group: "adult" });
  await k.op("set_person", { name: "Ravi", group: "adult" });
  await k.op("set_slot", { name: "Lunch", kind: "main", order: 30 });
  await k.op("set_slot", { name: "Dinner", kind: "main", order: 50 });
  for (const [slot, names] of Object.entries(DISHES)) for (const name of names) await k.op("add_dish", { name, slot });
  return k;
}

describe("weekChunks", () => {
  it("splits a range at each Monday", () => {
    expect(weekChunks(SAT, MON)).toEqual([{ weekStart: "2026-11-23", from: SAT, to: SUN }, { weekStart: MON, from: MON, to: MON }]);
    expect(weekChunks(MON, "2026-12-02")).toEqual([{ weekStart: MON, from: MON, to: "2026-12-02" }]);
  });
});

describe("the range's text", () => {
  it("names the days; a range past a week names the dates", () => {
    expect(rangeTitle(SAT, MON)).toBe("Saturday to Monday is planned.");
    expect(rangeTitle(SAT, SAT)).toBe("Saturday is planned.");
    expect(rangeTitle(SAT, "2026-12-08")).toBe("Sat 28 Nov to Tue 8 Dec is planned.");
    const day = (date: string, label: string) => ({ date, label, meals: [] });
    const t = joinPlanTexts([{ days: [day(SAT, "Saturday")], standing: ["less oil"], unmet: [], new_dishes: [], question: null, link: "/a" },
      { days: [day("2026-12-04", "Friday")], standing: ["less oil"], unmet: [], new_dishes: [], question: "Is it OK?", link: "/b" }], "x");
    expect(t.days.map((d) => d.label)).toEqual(["Saturday", "Friday"]);
    const long = joinPlanTexts([{ days: [day(SAT, "Saturday")], standing: [], unmet: [], new_dishes: [], question: null, link: "/a" },
      { days: [day("2026-12-07", "Monday")], standing: [], unmet: [], new_dishes: [], question: null, link: "/b" }], "x");
    expect(long.days.map((d) => d.label)).toEqual(["Sat 28 Nov", "Mon 7 Dec"]);
    expect(t.standing).toEqual(["less oil"]);
    expect([t.question, t.link]).toEqual(["Is it OK?", "/a"]);
  });
});

describe("make_plan from a date", () => {
  it("3 days from today across a Monday: only those days, one message", async () => {
    const k = await household();
    const r = await k.op("make_plan", { from: SAT, days: 3 });
    expect(r.ok).toBe(true);
    expect([r.from, r.to]).toEqual([SAT, MON]);
    expect(dates(k)).toEqual([SAT, SUN, MON]);
    for (const d of listSlotDays(k.kit.db)) expect(d.dishes.length, `${d.date} ${d.slot}`).toBeGreaterThan(0);
    expect(r.message.startsWith("Saturday to Monday is planned.")).toBe(true);
    for (const day of ["*Saturday*", "*Sunday*", "*Monday*"]) expect(r.message.split(day).length, day).toBe(2);
    expect(r.message).not.toContain("*Tuesday*");
    expect(r.text).toBeUndefined();
    expect(r.week_start).toBeUndefined();
  });

  it("the next 4 days after the first 3 keep the first days as they were", async () => {
    const k = await household();
    await k.op("make_plan", { from: SAT, days: 3 });
    const shown = (from: string, to: string) => listSlotDays(k.kit.db, { from, to }).map((d) => `${d.date}|${d.slot}|${d.dishes.map((x) => x.dish).join(",")}`);
    const before = shown(SAT, MON);
    markConfirmed(k.kit.db, "looks good");
    const r = await k.op("make_plan", { from: "2026-12-01", days: 4 });
    expect(r.ok).toBe(true);
    expect(dates(k)).toEqual([SAT, SUN, MON, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(shown(SAT, MON)).toEqual(before);
    expect(r.message.startsWith("Tuesday to Friday is planned.")).toBe(true);
    expect(r.message).not.toContain("*Monday*");
  });

  it("keeps the family's own picks unless keep_edited is false", async () => {
    const k = await household();
    await k.op("make_plan", { from: SAT, days: 2 });
    await k.op("set_slot_day", { date: SUN, slot: "Lunch", dishes: ["Kadhi chawal"] });
    const lunch = () => listSlotDays(k.kit.db, { from: SUN, to: SUN, slot: "Lunch" })[0];
    await k.op("make_plan", { from: SAT, days: 2 });
    expect(lunch().dishes.map((d) => d.dish)).toEqual(["Kadhi chawal"]);
    await k.op("make_plan", { from: SAT, days: 2, keep_edited: false });
    expect(lunch().dishes.map((d) => d.dish)).not.toContain("Kadhi chawal");
    expect(lunch().dishes.length).toBeGreaterThan(0);
  });

  it("the whole-week call works as before", async () => {
    const k = await household();
    const r = await k.op("make_plan", { week_start: MON });
    expect(r.ok).toBe(true);
    expect(r.week_start).toBe(MON);
    expect(r.message.startsWith("Your week is planned.")).toBe(true);
    expect(r.text).toBeUndefined();
    expect(dates(k)).toHaveLength(7);
  });

  it("refuses a range it cannot plan, both shapes at once, and neither", async () => {
    const k = await household();
    expect((await k.op("make_plan", { from: SAT, days: 0 })).error).toContain("days must be a whole number from 1 to 14");
    expect((await k.op("make_plan", { from: SAT, days: 15 })).error).toContain("days must be a whole number from 1 to 14");
    expect((await k.op("make_plan", { from: "2026-11-20", days: 3 })).error).toContain("is over");
    expect((await k.op("make_plan", { from: SAT, days: 3, week_start: MON })).error).toContain("send one of");
    expect((await k.op("make_plan", {})).error).toContain("from (YYYY-MM-DD) and days");
  });

  it("from a day already past starts today", async () => {
    const k = await household();
    const r = await k.op("make_plan", { from: "2026-11-27", days: 3 });
    expect(r.from).toBe(SAT);
    expect(dates(k)).toEqual([SAT, SUN]);
  });
});

describe("the setup's plans", () => {
  it("fit one WhatsApp message: the days, the swap line, the Week page; the how-to held, not marked sent", async () => {
    const k = await household();
    await k.op("set_rule", { hard: false, what: "note", quote: "less oil" });
    const first = await k.op("make_plan", { from: SAT, days: 3 });
    markConfirmed(k.kit.db, "looks good");
    for (const r of [first, await k.op("make_plan", { from: "2026-12-01", days: 4 })]) {
      expect(r.ok).toBe(true);
      expect(r.intro).toBeUndefined();
      expect(r.message).toContain("All week: Less oil.");
      expect(r.message).toContain(SETUP_SWAP_LINE);
      for (const gone of ["How it works", "The whole week", "Tell me anything to change", "New this week"]) expect(r.message).not.toContain(gone);
      expect(r.message.trimEnd().split("\n").at(-1)).toMatch(/^\[Week page\]\(.+\)$/);
      expect(r.message.length).toBeLessThan(1000);
      expect(r.instructions).not.toContain("intro");
    }
    expect(k.rows("house").every((h: any) => h.intro_sent_at === null)).toBe(true);
  });

  it("once the first plan is a week old, a range plan is said in full with the how-to once", async () => {
    const k = await household();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveSlotDay(tx, { date: "2026-11-16", slot: "Lunch", status: "confirmed", dishes: [{ dish: "Rajma" }] }, "app", ch));
    const r = await k.op("make_plan", { from: SAT, days: 3 });
    expect(r.ok).toBe(true);
    expect(r.message).not.toContain(SETUP_SWAP_LINE);
    expect(r.message).toContain("Tell me anything to change.");
    expect(r.intro).toContain("How it works:");
    expect(r.instructions).toContain("intro");
    expect((await k.op("make_plan", { from: SAT, days: 3 })).intro).toBeUndefined();
  });
});
