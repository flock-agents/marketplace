// The owner's manual test of 4.4.1 (30 Nov), its exact words: no false "couldn't read your dishes", one person per name
// however a voice note spells it, no box of no one, no role never said, the plan from today when the day has barely begun.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { commit, listSlots, upsertSlot } from "./slotStore";
import { savePerson } from "./profiles";
import { DISHES_ASK, noDishesRead, respelt, sameNameSpelt, talksOfMeals, whoAsk } from "./setup";
import { answerWho, tidyBoxes } from "./update";
import { rolesSaidIn } from "./roles";
import { firstPlanDay } from "./setupStatus";
import { reminderText } from "./messages";

const HEADACHE = "ordering groceries on time so that the meals can be prepared and just remembering to do preparation uh whenever something requires pre preparation like soaking dal or something like that";
const MEALS = "for lunch we generally have roti sabzi of some form. sometimes we have rice and rajma. Dinner we, uh, have again roti sabzi most of the days. um if we are having sabzi and roti then we also add dal in general";
const none = { library: [], state: null } as any;
const meal = { slot: "Dinner", parts: [{ kind: "Roti", sub: null, dishes: [], words: "roti" }, { kind: "Dal", sub: null, dishes: [], words: "dal" }], frequency: null, days: null, often: "", quote: "roti sabzi dal" };

describe("1: \"I couldn't read your dishes\" only when nothing of their meals was read", () => {
  it("the meals read placed roti, sabzi and dal while the dishes read failed: no not-read", () => {
    expect(noDishesRead({ library: [], meals: [meal] } as any, none)).toBe(false);
    expect(talksOfMeals([MEALS])).toBe(true);
  });
  it("the first message is a headache, not their meals: never asked as dishes not read", () => {
    expect(noDishesRead({ library: [], meals: [] } as any, none)).toBe(true);
    expect(talksOfMeals([HEADACHE])).toBe(false);
    expect(DISHES_ASK).toContain("couldn't read your dishes");
  });
});

describe("2, new rule: one person per name, however a voice note spells it", () => {
  it("Ivani, Evani and Evaani are one daughter; Kritika is no one else", () => {
    expect(sameNameSpelt("Ivani", "Evaani")).toBe(true);
    expect(sameNameSpelt("Evani", "Evaani")).toBe(true);
    expect(sameNameSpelt("Kritika", "Evaani")).toBe(false);
    const household = { people: [{ name: "Yogesh", group: "adult", nicknames: [] }, { name: "Evaani", group: "child", nicknames: [] }] } as any;
    const read = { slots: [{ name: "Ivani's breakfast box", usual_people: ["Ivani"] }], rules: [{ who: "Evani" }], weekday_lunch: [{ person: "Kritika" }], family_cooks: [] } as any;
    expect(respelt(read, household)).toEqual({ Ivani: "Evaani", Evani: "Evaani" });
  });
  it("a name no one has is asked once, who and spelling, never a relation guessed", () => {
    expect(whoAsk("Kritika")).toBe("Just to check: who is Kritika to you, and is that the right spelling?");
  });
  it("\"Kritika is my wife\": saved once as his wife; the waitlist's spouse is her (no second person)", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Yogesh", relationship: "self" }, "t", ch);
      savePerson(tx, { name: "Evaani", relationship: "daughter", group: "child" }, "t", ch);
      expect(answerWho(tx, "Kritika", ["Kritika is my wife, spelt like that"], "t", ch)).toBe("Kritika");
      expect(answerWho(tx, "Kritika", ["yes she is my wife"], "t", ch)).toBe("Kritika");
      expect(answerWho(tx, "Ekam", ["there is no Ekam, that was a typo"], "t", ch)).toBeNull();
    });
    const home = k.rows("people").filter((p) => p.active !== 0 && p.usually_home !== 0).map((p) => p.name).sort();
    expect(home).toEqual(["Evaani", "Kritika", "Yogesh"]);
    expect(k.rows("people").find((p) => p.name === "Kritika").relationship).toBe("wife");
  });
  it("the boxes: \"Ivani's breakfast box\" is Evaani's, a box of no one known waits at no meal; exactly three people", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const p of ["Yogesh", "Evaani", "Kritika"]) savePerson(tx, { name: p }, "t", ch);
      upsertSlot(tx, { name: "Ivani's breakfast box", kind: "custom", order: 15 }, "t", ch);
      upsertSlot(tx, { name: "Ekam's tiffin", kind: "custom", order: 25 }, "t", ch);
      tidyBoxes(tx, "t", ch);
    });
    const boxes = listSlots(k.kit.db).filter((s) => s.kind !== "main").map((s) => s.name);
    expect(boxes).toEqual(["Evaani's breakfast box"]);
    expect(k.rows("people").filter((p) => p.active !== 0)).toHaveLength(3);
  });
});

describe("4: a role only when said", () => {
  it("\"Kritika generally decides what gets cooked\" gives her deciding; nobody said who buys: no one buys", () => {
    const lines = [{ who: "Yogesh", text: "Kritika generally decides what gets cooked each day" }, { who: "Yogesh", text: "we have a cook that comes in the morning as well as in the evening" }];
    expect(rolesSaidIn({ decides: ["Kritika"], shops: ["Yogesh"] }, lines)).toEqual({ decides: ["Kritika"] });
    expect(rolesSaidIn({ decides: ["Yogesh"], shops: ["Yogesh"] }, [{ who: "Yogesh", text: "for lunch we generally have roti sabzi" }])).toBeNull();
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
