// The owner's manual test of 4.4.1 (30 Nov), its exact words: one person per name however a voice note spells it (the read's,
// planner 4.5), leftovers for a meal, the plan from today when the day has barely begun, new people in one question.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { whoAsk } from "./setup";
import { readSystem } from "./readPrompt";
import { firstPlanDay } from "./setupStatus";
import { reminderText } from "./messages";


describe("2, new rule: one person per name, however a voice note spells it (the read's judgement, readPrompt.ts)", () => {
  const ok = (json: unknown) => ({ ok: true as const, json, model: "fake" });
  it("the prompt tells a misheard spelling and a name that is no one", () => {
    const s = readSystem();
    expect(s).toContain("a name spelt two ways");
    expect(s).toContain("\"that was a typo\"");
  });
  it("\"Ivani\" in a voice note is the saved Evaani; \"Kritika is my wife\" is saved once; \"there is no Ekam\" makes no one", async () => {
    let read: unknown = {};
    const k = await boot({ model: async (req) => (req.purpose === "update: read the new lines" ? ok(read) : { ok: false, code: "unavailable", message: "x" }),
      household: async () => ({ "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Evaani", relation: "daughter", group: "child" }] }) });
    read = { profiles: [{ who: "Evaani", goals: ["high_calorie"], quote: "Ivani needs more calories" }] };
    await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "Ivani needs more calories" }] });
    read = { people: [{ op: "add", name: "Kritika", relationship: "wife", quote: "Kritika is my wife" }] };
    await k.op("update", { chat: [{ id: "q2", who: "Butler", text: whoAsk("Kritika") }, { id: "m2", who: "Yogesh", text: "Kritika is my wife, spelt like that" }] });
    read = {};
    await k.op("update", { chat: [{ id: "q3", who: "Butler", text: whoAsk("Ekam") }, { id: "m3", who: "Yogesh", text: "there is no Ekam, that was a typo" }] });
    const home = k.rows("people").filter((p) => p.active !== 0 && p.usually_home !== 0).map((p) => p.name).sort();
    expect(home).toEqual(["Evaani", "Kritika", "Yogesh"]);
    expect(k.rows("people").find((p) => p.name === "Kritika").relationship).toBe("wife");
    expect(k.rows("profiles").map((p) => p.who)).toEqual(["Evaani"]);
  });
  it("a name no one has is asked once, who and spelling, never a relation guessed", () => {
    expect(whoAsk("Kritika")).toBe("Just to check: who is Kritika to you, and is that the right spelling?");
  });
});

describe("6: \"we have some leftovers for Sunday morning\"", () => {
  it("a breakfast of the leftovers reads as that, nothing cooked or bought", () => {
    const m = (slot: string, skip: any, dishes: string[] = []) => ({ id: slot, date: "2026-12-06", slot, ordered_in: skip !== null, skip, note: null, people: [], status: "planned", dishes: dishes.map((n) => ({ id: n, name: n })) }) as any;
    const text = reminderText({ which: "evening", meals: [m("Breakfast", "leftovers"), m("Lunch", null, ["Roti", "Bhindi"]), m("Dinner", "ordered_in")], ask_ingredients: [], added: [], cart_items: [], asks: [], delivery_gap: null, ordered: [], carts: [], empty: false });
    expect(text).toBe("Tomorrow:\nBreakfast: leftovers\nLunch: Roti, Bhindi\nDinner: ordering in");
  });
});

describe("7: the first plan from today when the day has barely begun", () => {
  it("Monday 00:22 starts Monday; Monday 10:00 starts Tuesday", () => {
    expect(firstPlanDay("2026-11-30", new Date(2026, 10, 30, 0, 22))).toBe("2026-11-30");
    expect(firstPlanDay("2026-11-30", new Date(2026, 10, 30, 10, 0))).toBe("2026-12-01");
  });
});

describe("several new people in one turn are one question", async () => {
  const { mergeWho } = await import("./setupStatus");
  it("Kritika and Ivani found together: one confirm, both keys asked with it; a fast stays its own", () => {
    const who = (n: string) => ({ key: `who:${n.toLowerCase()}`, text: whoAsk(n), kind: "who" as const });
    const out = mergeWho([who("Kritika"), { key: "fast:dad", text: "What does dad eat on Tuesday?", kind: "fast" }, who("Ivani")]);
    expect(out.map((a) => a.text)).toEqual(["Just to check: who are Kritika and Ivani to you, and are those the right spellings?", "What does dad eat on Tuesday?"]);
    expect(out[0].also).toEqual(["who:ivani"]);
  });
});
