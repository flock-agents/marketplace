// Round 11 follow-up (the owner on round 9, N2-N3; /tmp/loop-findings.md).
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { saidDates, startDate } from "./dates";
import { listStays } from "./profiles";
import { commit, listSlotDays, upsertSlot } from "./slotStore";
import { savePerson } from "./profiles";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });

describe("N2: a date said by its weekday is worked out in code", () => {
  it("\"next Friday for 10 days\" on Monday 30 Nov: Friday 4 Dec to Sunday 13 Dec; Friday means Friday", () => {
    expect(startDate("2026-11-30", "Fri")).toBe("2026-12-04");
    expect(startDate("2026-11-30", "Fri", "following")).toBe("2026-12-11");
    expect(startDate("2026-12-04", "Fri")).toBe("2026-12-11");
    expect(saidDates({ starts: { day: "Fri", week: "coming" }, for_days: 10 }, "2026-11-30")).toEqual({ from: "2026-12-04", to: "2026-12-13" });
  });
  it("a stay read with starts and for_days is saved from that Friday, whatever from the read wrote", async () => {
    const read = { stays: [{ who: ["Parents"], starts: { day: "Fri", week: "coming" }, for_days: 10, from: "2026-12-05", quote: "my parents are coming next Friday for 10 days" }] };
    const k = await boot({ model: async (req: ModelRequest) => (req.purpose === "update: read the new lines" ? ok(read) : ok({})), now: () => new Date(2026, 10, 30, 9) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => savePerson(tx, { name: "Parents", home: "visits" }, "t", ch));
    await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "my parents are coming next Friday for 10 days" }] });
    expect(listStays(k.kit.db).map((s) => [s.from, s.to])).toEqual([["2026-12-04", "2026-12-13"]]);
  });
});

describe("N3: a free breakfast day is an everyday dish, week after week", () => {
  it("chapati-sabzi most days and dosa once a week: the free day is the everyday idli both weeks, never Rava, Oats or Ragi idli", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 30, 7) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Yogesh" }, "t", ch);
      upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Roti", words: "chapati" }, { kind: "Sabzi", sub: "Sabzi", words: "sabzi" }], share: "usually" },
        { parts: [{ kind: "Dosa", words: "dosa or uttapam", dish: "Dosa" }], share: "1/week" }] }, "t", ch);
    });
    for (const from of ["2026-11-30", "2026-12-07", "2026-12-14"]) expect((await k.op("make_plan", { from, days: 7 })).ok).toBe(true);
    const all = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-20" }).flatMap((d) => d.dishes.map((x) => x.dish));
    for (const x of ["Oats idli", "Ragi idli", "Rava idli"]) expect(all).not.toContain(x);
  });
});
