// A planned meal swapped as the family said it (Shiva's family, 29 Nov: A1, A4, A5). Their own words and plates.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { swapPlate } from "./update";
import { upsertLibrary, upsertSlot, commit } from "./slotStore";

const FRI = "2026-12-04", TUE = "2026-12-01", WED = "2026-12-02";
async function house() {
  const k = await boot();
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50 }, "t", ch);
    for (const name of ["Bhindi", "Aloo gobi", "Cabbage sabzi"]) upsertLibrary(tx, { name, slot: "Dinner", kind: "Sabzi", sub: "Sabzi" }, "t", ch);
  });
  const day = (date: string, dishes: string[]) => k.plan([{ date, slot: "Dinner", dishes: dishes.map((name) => ({ name })) }])[0];
  return { k, day };
}

describe("a swap to a plate said is that plate, one dish for each food said", () => {
  it("\"just do chapati with dal and a sabji instead\" of the capsicum rice: one dal, the plate's own, never a \"Dal\" or \"Sabji\"", async () => {
    const { k, day } = await house();
    const fri = day(FRI, ["Capsicum rice", "Lauki chana dal", "Toor dal", "Cabbage sabzi", "Chapati"]);
    expect(swapPlate(k.kit.db, fri, "Capsicum rice", ["chapati", "one dal", "a sabji"], ["north_indian"])).toEqual(["Chapati", "Lauki chana dal", "Cabbage sabzi"]);
  });
  it("\"do a sabji instead, like aloo gobi, everyone has dal and sabji with chapati\": the dal they had stays", async () => {
    const { k, day } = await house();
    const tue = day(TUE, ["Lemon rice", "Masoor dal"]);
    expect(swapPlate(k.kit.db, tue, "Lemon rice", ["aloo gobi", "chapati"], ["north_indian"])).toEqual(["Aloo gobi", "Chapati", "Masoor dal"]);
  });
  it("a category word with no dish of it on the plate is one of their own dishes of that kind, by name", async () => {
    const { k, day } = await house();
    const wed = day(WED, ["Mango rice", "Chana dal"]);
    const plate = swapPlate(k.kit.db, wed, "Mango rice", ["chapati", "a dal", "sabji"], ["north_indian"]);
    expect(plate.slice(0, 2)).toEqual(["Chapati", "Chana dal"]);
    expect(["Bhindi", "Aloo gobi", "Cabbage sabzi"]).toContain(plate[2]);
    expect(plate).toHaveLength(3);
    expect(plate.map((d) => d.toLowerCase())).not.toEqual(expect.arrayContaining(["sabji", "dal", "sabzi"]));
  });
  it("\"maybe just paneer with some sabzi instead\" of the shahi paneer: a paneer dish and a sabzi by name, never \"Paneer, Sabzi\" (round 10)", async () => {
    const { k, day } = await house();
    const wed = day(WED, ["Phulka", "Beans sabzi", "Shahi paneer"]);
    const plate = swapPlate(k.kit.db, wed, "Shahi paneer", ["paneer", "some sabzi"], ["north_indian"]);
    expect(plate).not.toContain("Paneer");
    expect(plate.map((d) => d.toLowerCase())).not.toEqual(expect.arrayContaining(["sabzi", "sabji"]));
    expect(plate.some((d) => /paneer/i.test(d))).toBe(true);
    expect(plate).toContain("Beans sabzi");
  });
  it("one dish said is that dish in place of the one swapped; a category word is still named", async () => {
    const { k, day } = await house();
    const d = day(TUE, ["Chapati", "Mixed dal", "Bhindi"]);
    expect(swapPlate(k.kit.db, d, "Mixed dal", ["rajma"], ["north_indian"])).toEqual(["Chapati", "Rajma", "Bhindi"]);
    const named = swapPlate(k.kit.db, d, "Bhindi", ["sabji"], ["north_indian"]);
    expect(named[2]).not.toMatch(/^sab[jz]i$/i);
  });
});
