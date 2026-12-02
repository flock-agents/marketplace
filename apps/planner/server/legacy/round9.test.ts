// Round 9 (Shiva on round 6, V1-V3; /tmp/loop-findings.md): the run's own read answers through a fake model.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { listRules, listSlots, upsertSlot, commit } from "./slotStore";
import { plateMeals } from "./plates";
import { plainOwnPlate } from "./read";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const DINNER = [{ parts: [{ kind: "Roti", words: "chapati" }, { kind: "Dal", words: "dal" }] }, { parts: [{ kind: "Roti", words: "chapati" }, { kind: "Gravy", words: "some kind of gravy" }] },
  { parts: [{ kind: "Roti", words: "chapati" }, { kind: "Sabzi", sub: "Sabzi", words: "dry sabji", dish: "Aloo gobi" }] }, { parts: [{ kind: "Roti", words: "chapati" }, { kind: "Dal", sub: "Rajma/Chole", words: "chole", dish: "Chole" }] }];

describe("V3: a person's own meal after a fast is their own plain plate, never a copy of the family's", () => {
  it("the dinner's bread, from the dinner, and its most usual side, filled on its own", () => {
    expect(plainOwnPlate({ name: "Dinner", templates: DINNER } as any)).toEqual([{ from: "Dinner", kind: "Roti" }, { kind: "Dal", words: "dal" }]);
  });
  it("\"on Thursday nights he gets a light dinner\" read as his own meal with no plate: chapati and a dal; a box stays the meal as made", async () => {
    const read = { meals: [
      { op: "add", name: "Appa's dinner", kind: "custom", instead_of: "Dinner", usual_people: ["Appa"], days: ["Thu"], quote: "on Thursday nights he gets a light dinner, nothing heavy" },
      { op: "add", name: "Agastya's tiffin", kind: "custom", instead_of: "Lunch", usual_people: ["Agastya"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], quote: "agastya's tiffin is similar to lunch" },
    ] };
    const k = await boot({ model: async (req: ModelRequest) => (req.purpose === "update: read the new lines" ? ok(read) : ok({})), now: () => new Date(2026, 10, 30, 7) });
    for (const name of ["Shiva", "Appa", "Agastya"]) await k.op("set_person", { name, group: "adult" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: DINNER }, "t", ch));
    await k.op("update", { chat: [{ id: "m1", who: "Shiva", text: "on Thursday nights he gets a light dinner, nothing heavy. agastya's tiffin is similar to lunch" }] });
    // 4.6: his own dinner and the box are plate rules; seen as the meals they were (plates.ts plateMeals).
    const slots = [...listSlots(k.kit.db), ...plateMeals(listRules(k.kit.db), listSlots(k.kit.db))];
    expect(slots.find((s) => s.name === "Appa's dinner")?.templates?.[0].parts).toEqual([{ from: "Dinner", kind: "Roti" }, { kind: "Dal", words: "dal" }]);
    expect(slots.find((s) => s.name === "Agastya's tiffin")?.templates?.[0].parts).toEqual([{ from: "Lunch" }]);
  });
});
