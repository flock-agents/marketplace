// Round 11 (Shiva on round 8, S8-1..3; /tmp/loop-findings.md): what code enforces. No model.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { commit, listRules, listSlotDays, upsertSlot } from "./slotStore";
import { fixtureWrite } from "./route/savePoint";
const { saveSlotDay } = fixtureWrite;
import { savePerson } from "./profiles";
import { spacedDate } from "./update";

const NOW = () => new Date(2026, 10, 30, 7, 0);
const LUNCH = [{ parts: [{ kind: "Rice" }, { kind: "Rice curry", sub: "Sambar" }] }, { parts: [{ kind: "Rice" }, { kind: "Dal", sub: "Rajma/Chole", dish: "Rajma" }], share: "2/week" as const },
  { parts: [{ kind: "Flavoured rice", dish: "Bisi bele bath" }], days: ["Sat" as const] }];
async function week() {
  const k = await boot({ now: NOW });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of ["Shiva", "Agastya"]) savePerson(tx, { name: n }, "t", ch);
    upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: LUNCH }, "t", ch);
    upsertSlot(tx, { name: "Agastya's tiffin", kind: "custom", order: 35, usual_people: ["Agastya"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], templates: [{ parts: [{ from: "Lunch" }] }] }, "t", ch);
    const plates: Record<string, string[]> = { "2026-12-01": ["Rice", "Drumstick sambar"], "2026-12-02": ["Curd rice"], "2026-12-03": ["Rice", "Rajma"], "2026-12-04": ["Curd rice"], "2026-12-05": ["Bisi bele bath"] };
    for (const [date, dishes] of Object.entries(plates)) {
      saveSlotDay(tx, { date, slot: "Lunch", people: ["Shiva", "Agastya"], dishes: dishes.map((dish) => ({ dish })) }, "app", ch);
      if (date !== "2026-12-05") saveSlotDay(tx, { date, slot: "Agastya's tiffin", people: ["Agastya"], dishes: dishes.map((dish) => ({ dish })) }, "app", ch);
    }
  });
  return k;
}

describe("S8-2: \"twice a week, add it somewhere\" never beside a day that has it", () => {
  it("rajma chawal the read put on Friday, beside Thursday's: moved to the nearest free day, never Saturday's bisi bele bath", async () => {
    const k = await week();
    const quote = "we do rajma chawal twice a week so can you add that in somewhere?";
    expect(spacedDate(k.kit.db, { date: "2026-12-04", meal: "Lunch", dishes: ["Rice", "Rajma"], quote }, "2026-11-30")).toBe("2026-12-01");
    expect(spacedDate(k.kit.db, { date: "2026-12-04", meal: "Lunch", dishes: ["Rice", "Rajma"], quote: "rajma chawal on friday" }, "2026-11-30")).toBe("2026-12-04");
  });
});

describe("S8-1: a box that is the lunch as made follows the lunch", () => {
  it("Wednesday's lunch set to rice, sambar and aloo gobi: the tiffin is too, never the old curd rice", async () => {
    const k = await week();
    await k.op("set_slot_day", { date: "2026-12-02", slot: "Lunch", dishes: ["Rice", "Sambar", "Aloo gobi"] });
    // Round 16: the change goes through the plan's loop, whose plate migration makes the as-made box his packed plate of the
    // lunch (4.6): the box is the lunch as set, never the old curd rice.
    const day = listSlotDays(k.kit.db, { from: "2026-12-02", to: "2026-12-02" });
    expect(day.find((d) => d.slot === "Agastya's tiffin")).toBeUndefined();
    expect(listRules(k.kit.db).find((r) => r.what === "packed")).toMatchObject({ who: "Agastya", slots: ["Lunch"] });
    expect(day.find((d) => d.slot === "Lunch")!.dishes.map((d) => d.dish)).toEqual(["Rice", "Sambar", "Aloo gobi"]);
  });
});
